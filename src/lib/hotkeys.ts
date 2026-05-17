type HotkeyCallbacks = {
  onPressed: () => void;
  onReleased: () => void;
};

type Unsubscribe = () => Promise<void> | void;

export async function registerPushToTalkHotkey(
  hotkey: string,
  callbacks: HotkeyCallbacks
): Promise<Unsubscribe> {
  const unregisterFns: Unsubscribe[] = [];

  try {
    const shortcut = await import("@tauri-apps/plugin-global-shortcut");
    await shortcut.unregisterAll();
    await shortcut.register(hotkey, (event) => {
      if (event.state === "Pressed") callbacks.onPressed();
      if (event.state === "Released") callbacks.onReleased();
    });
    unregisterFns.push(() => shortcut.unregister(hotkey));
  } catch (error) {
    console.warn("Tauri global shortcut unavailable; using focused window fallback.", error);
  }

  const pressedKeys = new Set<string>();
  const onKeyDown = (event: KeyboardEvent) => {
    if (!matchesHotkey(event, hotkey) || pressedKeys.has(hotkey)) return;
    pressedKeys.add(hotkey);
    callbacks.onPressed();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (!matchesHotkey(event, hotkey)) return;
    pressedKeys.delete(hotkey);
    callbacks.onReleased();
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  unregisterFns.push(() => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
  });

  return async () => {
    await Promise.all(unregisterFns.map((fn) => fn()));
  };
}

function matchesHotkey(event: KeyboardEvent, hotkey: string) {
  const normalized = hotkey.toLowerCase();
  if (normalized === event.key.toLowerCase()) return true;
  if (normalized === event.code.toLowerCase()) return true;

  const parts = normalized.split("+");
  const key = parts.at(-1);
  if (!key) return false;

  const modifierOk =
    parts.includes("ctrl") === event.ctrlKey &&
    parts.includes("shift") === event.shiftKey &&
    parts.includes("alt") === event.altKey;

  return modifierOk && (key === event.key.toLowerCase() || key === event.code.toLowerCase());
}
