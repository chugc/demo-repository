/**
 * The OS surface the Windows build provides to the Download Manager.
 *
 * The real store (src/store.jsx) owns windows, workspaces, a dock and a fake
 * file system. On Windows the app is only the manager, so everything the
 * manager actually touches is supplied here — and deliberately nothing more,
 * so a future component that reaches for the desktop fails loudly at review
 * time instead of silently working only in the demo.
 */
export const WINDOWS_OS = {
  prefs: { shell: 'windows', theme: 'dark', textScale: 13, reduceMotion: false, sound: true, showSeconds: false },
  setPref: () => {},
  windows: [],
  visibleWindows: [],
  focused: null,
  viewport: { w: window.innerWidth, h: window.innerHeight },
  isMobile: false,
  fx: {},
  /** Toasts are real OS notifications in the native shell, a console note in the browser. */
  notify: (toast) => {
    if (window.cgc?.isNative) {
      window.cgc.notify?.(toast.title, toast.body);
    } else {
      console.info(`[toast] ${toast.title}${toast.body ? ' — ' + toast.body : ''}`);
    }
    return 'native-toast';
  },
  /**
   * The manager calls this when a finished file should be shown. There is no
   * desktop to open: hand it to the OS file manager instead.
   */
  openApp: (appId, props = {}) => {
    if (props?.path && window.cgc?.showInFolder) window.cgc.showInFolder(props.path);
  },
  closeWindow: () => {},
  dismissToast: () => {},
  updateWindow: () => {},
  lock: () => {},
  setOverview: () => {},
};
