import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, fauxProvider, type Model } from "@earendil-works/pi-ai";
import {
  createExtensionRuntime,
  DefaultResourceLoader,
  ExtensionRunner,
  getPackageDir,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionUIContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";

export async function createTestModelRegistry(
  teardown: AsyncDisposableStack,
): Promise<ModelRegistry> {
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  teardown.defer(() => modelRuntime.dispose());
  return new ModelRegistry(modelRuntime);
}

async function loadSdkSnapshots(): Promise<{
  defaultUi: Readonly<Omit<ExtensionUIContext, "theme">>;
  themes: ReadonlyMap<string, Theme>;
}> {
  await using teardown = new AsyncDisposableStack();
  const { path: cwd } = teardown.use(await mkdtempDisposable(join(tmpdir(), "pi-goal-sdk-")));
  const packageDir = getPackageDir();
  const themesDir = join(
    packageDir,
    existsSync(join(packageDir, "dist/modes/interactive/theme")) ? "dist" : "src",
    "modes/interactive/theme",
  );
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: join(cwd, "agent"),
    settingsManager: SettingsManager.inMemory(),
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: true,
    noThemes: true,
    additionalThemePaths: [themesDir],
  });
  await loader.reload();

  const themes = new Map<string, Theme>();
  for (const theme of loader.getThemes().themes) {
    if (theme.name !== undefined) {
      themes.set(theme.name, theme);
    }
  }

  const runner = new ExtensionRunner(
    [],
    createExtensionRuntime(),
    cwd,
    SessionManager.inMemory(cwd),
    await createTestModelRegistry(teardown),
  );
  const { theme: _liveTheme, ...uiDefaults } = runner.getUIContext();
  return { defaultUi: Object.freeze(uiDefaults), themes };
}

const { defaultUi, themes } = await loadSdkSnapshots();

export function testTheme(name = "dark"): Theme {
  const theme = themes.get(name);
  assert.ok(theme, `Expected built-in Pi theme "${name}" to be loaded.`);
  return theme;
}

export function testUi(): ExtensionUIContext {
  return { ...defaultUi, theme: testTheme(), confirm: async () => true };
}

export function testModel(contextWindow: number): Model<string> {
  return fauxProvider({
    provider: "test",
    models: [{ id: "test-model", contextWindow }],
  }).getModel();
}

/** Construction does not start the renderer or take over stdin. */
export function testTui(): TuiMainScreen {
  return new TuiMainScreen(new ProcessTerminal());
}
