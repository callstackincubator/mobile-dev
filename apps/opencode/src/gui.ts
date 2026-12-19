import { Command, MenuItem, Plugin, type SessionRef } from "@opencode/plugin/gui";
import { Browser } from "@opencode/plugin/gui/browser";
import { MobileDev, panelUrl } from "./rpc.ts";

export default Plugin.define({
  setup(ctx) {
    const browser = ctx.use(Browser);
    const current = () => {
      const session = ctx.sessions.current();
      return session?.server.builtin && session.location && !session.pending ? session : undefined;
    };

    async function show(session: SessionRef, value: unknown) {
      const url = panelUrl(value);
      if (!url || current()?.key !== session.key) return;
      const pane = browser();
      if (pane.status !== "active") {
        ctx.toast.show({ title: "Enable OpenCode’s Browser extension to open Mobile Dev.", variant: "error" });
        return;
      }
      // The Browser model may not be loaded before the first command. The
      // experimental open API waits for it to become available.
      if (pane.value.canOpen(session, url)) pane.value.open(session, url);
      else await pane.value.experimental.open(session, url);
    }

    async function open() {
      const session = current();
      if (!session?.location) return;
      try {
        const result = await session.server.client.rpc(MobileDev).open({ sessionID: session.id }, { location: session.location });
        await show(session, (result as { url: unknown }).url);
      } catch {
        ctx.toast.show({ title: "Mobile Dev could not start", description: "Check the plugin setup and try again.", variant: "error" });
      }
    }

    ctx.add(Command, () => ({
      id: "open",
      title: "Open Mobile Dev",
      enabled: !!current(),
      slash: { name: "mobile-dev" },
      run: open,
    }));
    ctx.add(MenuItem, (): MenuItem | undefined => current() && ({
      menu: "session.panel",
      id: "open",
      title: "Mobile Dev",
      icon: "globe",
      run: () => void open(),
    }));

    return ctx.client.rpc(MobileDev).events.on("opened", event => {
      const { sessionID, url } = event.data as { sessionID: string; url: unknown };
      const session = current();
      if (session?.id === sessionID) {
        void show(session, url).catch(() => {
          ctx.toast.show({ title: "The Mobile Dev panel could not open", variant: "error" });
        });
      }
    });
  },
});
