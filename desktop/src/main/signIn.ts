import { createRequire } from "node:module";
import { join } from "node:path";
import { app } from "electron";

type Session = {
  start(url: string, scheme: string, reply: (address: string | null) => void): void;
  cancel(): void;
};

let native: Session | undefined;

export const session: Session = {
  start(url, scheme, reply) {
    const root = app.getAppPath();
    const folder = app.isPackaged ? process.resourcesPath : join(root, "node_modules", ".cache");
    native ??= createRequire(join(root, "package.json"))(join(folder, "SignIn.node")) as Session;
    native.start(url, scheme, reply);
  },
  cancel() {
    native?.cancel();
  },
};
