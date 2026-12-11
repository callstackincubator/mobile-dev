import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, CameraIcon, CheckIcon, HouseIcon, LoaderCircleIcon, CopyIcon, PowerIcon, SmartphoneIcon, Undo2Icon, type LucideIcon } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import type { DeviceWorkspace } from "../device-workspace";
import type { Platform } from "../device-inventory";
import { DeviceSettings } from "./device-settings";
import { bindScreenAnnotations, ScreenAnnotationsStore } from "../screen-annotations";
import { ScreenAnnotationOverlay, ScreenSelectButton } from "./screen-annotations";
import { TestRecorderOverlay } from "./test-recorder-overlay";

const deviceButtons: { action: string; icon: LucideIcon; label: string }[] = [
  { action: "home", icon: HouseIcon, label: "Home" },
  { action: "app-switcher", icon: CopyIcon, label: "App switcher" },
];
const tvButtons: { code: string; icon: LucideIcon; label: string }[] = [
  { code: "ArrowLeft", icon: ArrowLeftIcon, label: "TV left" },
  { code: "ArrowUp", icon: ArrowUpIcon, label: "TV up" },
  { code: "ArrowDown", icon: ArrowDownIcon, label: "TV down" },
  { code: "ArrowRight", icon: ArrowRightIcon, label: "TV right" },
  { code: "Enter", icon: CheckIcon, label: "TV select" },
  { code: "Escape", icon: Undo2Icon, label: "TV menu" },
];

// The stream controller owns the canvas after mount; keep this subtree stable so log batches never reset a live device.
export const SimulatorView = memo(function SimulatorView({ workspace, paneKey, deviceId, platform, name, active }: { workspace: DeviceWorkspace; paneKey: number; deviceId?: string; platform: Platform; name: string; active: boolean }) {
  const [annotations] = useState(() => new ScreenAnnotationsStore());
  const label = platform === "ios" ? "iOS" : "Android";
  const sidebar = document.documentElement.dataset.view !== "workspace";
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (root.current) return workspace.mount(paneKey, root.current); }, [workspace, paneKey]);
  return <section ref={root} data-device-pane={paneKey} data-active={active} className="simulator-panel group/simulator @container relative flex h-full min-w-0 flex-1 flex-col" data-platform={platform} aria-label={name}>
    <header className="panel-toolbar flex h-9 shrink-0 items-center border-b px-2">
      <div className="flex w-full min-w-0 items-center gap-1" role="toolbar" aria-label={`${label} controls`}>
        <span data-element="platform-label" className="min-w-0 flex-1 text-xs text-muted-foreground">{label}</span>
        {tvButtons.map(({ code, icon: Icon, label }) => <Button key={code} variant="ghost" size="icon" className="hidden size-7 shrink-0" data-tv-key={code} title={label} aria-label={label} disabled><Icon /></Button>)}
        {deviceButtons.map(({ action, icon: Icon, label }) => <Button key={action} variant="ghost" size="icon" className="shrink-0 data-[unsupported=true]:text-muted-foreground data-[unsupported=true]:cursor-not-allowed data-[unsupported=true]:disabled:pointer-events-auto data-[unsupported=true]:hover:bg-transparent data-[unsupported=true]:hover:text-muted-foreground" data-button={action} title={label} aria-label={label} disabled><Icon /></Button>)}
        <Button variant="ghost" size="icon" className="shrink-0" data-element="screenshot" title="Screenshot to chat and clipboard" aria-label="Screenshot to chat and clipboard" disabled><CameraIcon /></Button>
        <ScreenSelectButton store={annotations} />
      </div>
    </header>
    <section ref={element => { if (element) bindScreenAnnotations(element, annotations); }} data-element="stage" className="group/stage relative grid min-h-0 flex-1 place-items-center overflow-hidden p-6 @max-[280px]:p-3" aria-label="Live simulator screen">
      <Empty className="absolute inset-0 group-has-[[data-element=empty][hidden]]/stage:hidden"><EmptyHeader><EmptyMedia variant="icon"><SmartphoneIcon /></EmptyMedia><EmptyTitle data-element="empty" role="status">Loading devices...</EmptyTitle><EmptyDescription data-element="empty-description">Finding available {platform === "ios" ? "iOS devices" : "Android devices"}.</EmptyDescription></EmptyHeader></Empty>
      <div data-element="device-frame" hidden>
        <img data-element="device-bezel" className="pointer-events-none absolute inset-0 z-1 size-full select-none" alt="" draggable={false} hidden />
        <div data-element="device-nine-patch" className="pointer-events-none absolute inset-0 z-3" hidden />
        <canvas data-element="screen" className="block size-full touch-none bg-black outline-none" tabIndex={0} aria-label={`${label} screen. Click or drag to interact. Focus to type.`} />
      </div>
      <div data-element="tv-remote-status" className="pointer-events-none absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-background/90 px-2.5 py-1 text-xs text-muted-foreground" role="status" hidden><LoaderCircleIcon className="size-3.5 animate-spin" />Preparing TV remote…</div>
      <div data-element="stopped" className="absolute inset-0 z-10 bg-background/70" hidden><Empty><EmptyHeader><EmptyMedia variant="icon"><PowerIcon /></EmptyMedia><EmptyTitle>Device stopped</EmptyTitle></EmptyHeader><EmptyContent><Button data-element="start-device" size="sm">Start device</Button></EmptyContent></Empty></div>
      <ScreenAnnotationOverlay store={annotations} />
      <TestRecorderOverlay store={annotations} deviceId={deviceId} platform={platform} />
    </section>
    {/* The notice wraps: a cut-off error hides the step that fixes it. Over the stage, the footer
        spans its width so the notice wraps there, and lets touches through to the screen around it. */}
    <footer className={sidebar ? "pointer-events-none absolute inset-x-2 bottom-2 z-30 flex items-end justify-end gap-x-1 text-[10px] text-muted-foreground *:pointer-events-auto" : "flex min-h-11 shrink-0 items-center gap-x-3 border-t px-2 py-1.5 text-[10px] text-muted-foreground"}>
      <span data-element="notice" className={`${sidebar ? "max-w-80" : "flex-1"} min-w-0 rounded bg-background/90 px-1 text-xs leading-snug break-words data-[tone=error]:text-destructive`} role="status" hidden><span data-element="notice-message" /></span>
      <span data-element="screenshot-status" className="sr-only" hidden />
      <DeviceSettings platform={platform} />
    </footer>
  </section>;
});
