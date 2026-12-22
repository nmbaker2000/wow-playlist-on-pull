import { ipcRenderer, webFrame } from "electron";

// The request is synchronous so the scripts are in place before YouTube's first inline script reads its ad data.
// This file runs sandboxed and cannot import other app modules, so the channel name is repeated in youtubeSessionPrivacy.
const scripts = ipcRenderer.sendSync("youtube:get-scriptlets", window.location.href) as string[];

for (const script of scripts) {
  // The block keeps helper classes, which several scripts declare under the same names, from colliding.
  void webFrame.executeJavaScript(`{\n${script}\n}`).catch(() => undefined);
}
