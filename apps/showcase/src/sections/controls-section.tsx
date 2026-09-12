/**
 * `@luma/ui`, in its variants and its states.
 *
 * The states are the point. Any component library can show a primary button; the
 * questions a workbench has to answer are what a button looks like when it is
 * disabled, whether the focus ring survives on top of an accent fill, what a
 * dialog's scrim reads like over a dark page, and what happens when four toasts
 * arrive at once. So each family gets its states rather than its prettiest
 * instance.
 *
 * ## Why nothing here is wrapped in a helper
 *
 * A specimen that needed a wrapper to render correctly would be a specimen that
 * is lying about how the component is used. Everything below is written the way
 * an application writes it — same imports, same props, no adapter.
 *
 * ## Two deliberate absences in this package, demonstrated rather than worked around
 *
 * `TextField` is a plain `<input>` and `IconButton` requires an `aria-label`,
 * because neither can derive a name for itself: a field's name belongs to
 * whatever layout it sits in, and an icon is a drawing whose name is the shape
 * rather than the action. So the specimens below spell out `<label htmlFor>`
 * pairs and accessible names, which is not ceremony — it is the API saying out
 * loud what most libraries let you forget.
 */

import {
  Loader2,
  Pause,
  Play,
  Settings,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useState } from "react";

import {
  Button,
  Checkbox,
  CommandPalette,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  Radio,
  RadioGroup,
  RangeSlider,
  ScrollArea,
  SearchField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Slider,
  SplitPane,
  StatusIndicator,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextField,
  ToastProvider,
  Toggle,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useToast,
} from "@luma/ui";

import { Row, Section, Specimen } from "../components/specimen";

const COMMANDS = [
  { id: "open", label: "Open a file", group: "Library", shortcut: "Ctrl+O" },
  { id: "folder", label: "Add a folder", group: "Library" },
  { id: "rescan", label: "Rescan everything", group: "Library" },
  { id: "next", label: "Play next", group: "Playback", shortcut: "N" },
  { id: "mute", label: "Mute", group: "Playback" },
  { id: "theme", label: "Switch theme", group: "Appearance", hint: "Follows the OS by default" },
  { id: "devtools", label: "Open developer tools", group: "Advanced", disabled: true },
] as const;

export function ControlsSection() {
  return (
    <Section
      title="Design system components"
      summary="Liftable into an unrelated React project unchanged: no player, no storage, no platform SDK. Every specimen below is written the way an application writes it, states included — the disabled button and the failing status matter more than the pretty ones."
    >
      <Buttons />
      <Forms />
      <Feedback />
      <Overlays />
      <Layout />
    </Section>
  );
}

function Buttons() {
  return (
    <Specimen
      label="Buttons"
      note="Five variants, three sizes. There is no `loading` prop: a busy action is a disabled button with a spinner in it, composed by the caller, because only the caller knows what the action is waiting for."
      block
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="link">Link</Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg">Large</Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* The states that ship untested because they are the least pleasant
              to look at. Focus is deliberately absent: a ring rendered as a
              specimen is a ring that has been arranged to look right, and the
              real one is reachable with Tab. */}
          <Button disabled>Disabled</Button>
          <Button variant="secondary" disabled>
            Disabled secondary
          </Button>
          <Button variant="danger" disabled>
            Disabled danger
          </Button>
          <Button disabled aria-busy="true">
            <Loader2 aria-hidden="true" className="animate-spin" />
            Saving
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <IconButton icon={Play} aria-label="Play" />
          <IconButton icon={Pause} aria-label="Pause" variant="secondary" />
          <IconButton icon={SkipForward} aria-label="Next" size="sm" />
          <IconButton icon={Volume2} aria-label="Volume" size="lg" />
          <IconButton icon={Settings} aria-label="Settings" variant="ghost" />
          <IconButton icon={Play} aria-label="Unavailable" disabled />
        </div>
      </div>
    </Specimen>
  );
}

function Forms() {
  const [volume, setVolume] = useState(60);
  const [range, setRange] = useState<readonly [number, number]>([20, 70]);
  const [enabled, setEnabled] = useState(true);
  const [quality, setQuality] = useState("1080");
  const [mode, setMode] = useState("auto");
  const [search, setSearch] = useState("");

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <Specimen
          label="Text entry"
          note="Every DOM prop passes through and the accessible name is the caller's, by label, aria-label or aria-labelledby."
          block
        >
          <div className="flex w-full flex-col gap-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="showcase-library-name" className="text-xs text-text-muted">
                Library name
              </label>
              <TextField id="showcase-library-name" defaultValue="Films" />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="showcase-folder" className="text-xs text-text-muted">
                Folder
              </label>
              <TextField id="showcase-folder" placeholder="/media/films" />
              <p className="text-xs text-text-muted">
                A folder on this device. Nothing is uploaded.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="showcase-bad" className="text-xs text-text-muted">
                With an error
              </label>
              {/* The error is `aria-invalid` plus whatever the caller renders.
                  The component owns neither the message nor its wording — it
                  cannot know what went wrong. */}
              <TextField
                id="showcase-bad"
                defaultValue="/"
                aria-invalid="true"
                aria-describedby="showcase-bad-error"
              />
              <p id="showcase-bad-error" className="text-xs text-danger">
                That is the root of the filesystem, not a media folder.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="showcase-readonly" className="text-xs text-text-muted">
                Disabled
              </label>
              <TextField id="showcase-readonly" defaultValue="Read only" disabled />
            </div>
          </div>
        </Specimen>

        <Specimen label="Search and sliders" block>
          <div className="flex w-full flex-col gap-5">
            {/* `SearchField` is the one input that owns its value: it needs to
                read it to decide whether to show the clear button. */}
            <SearchField
              placeholder="Search the library"
              value={search}
              onValueChange={setSearch}
              aria-label="Search the library"
            />

            <div className="flex flex-col gap-1">
              <span className="text-xs text-text-muted">Volume — {volume}</span>
              <Slider
                value={volume}
                onValueChange={setVolume}
                min={0}
                max={100}
                step={1}
                aria-label="Volume"
              />
            </div>

            <div className="flex flex-col gap-1">
              {/* Two handles, and the constraint that matters: the low one can
                  never be dragged past the high one. */}
              <span className="text-xs text-text-muted">
                Trim range — {range[0]} to {range[1]}
              </span>
              <RangeSlider
                value={range}
                onValueChange={setRange}
                min={0}
                max={100}
                step={1}
                aria-label="Trim range"
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs text-text-muted">Disabled</span>
              <Slider value={40} min={0} max={100} disabled aria-label="Disabled" />
            </div>
          </div>
        </Specimen>
      </div>

      <Row>
        <Specimen label="Toggles">
          <div className="flex flex-col gap-3">
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled" />
            {/* A checkbox is three-valued as far as the DOM is concerned —
                `indeterminate` is a real state a "select all" control needs —
                so its callback receives that union and the caller narrows it.
                Nothing here narrows it with a truthiness test: `"indeterminate"`
                is a truthy string. */}
            <Checkbox
              checked={enabled}
              onCheckedChange={(checked) => setEnabled(checked === true)}
              aria-label="Checked"
            />
            <Toggle pressed={enabled} onPressedChange={setEnabled} aria-label="Bold">
              B
            </Toggle>
            <Toggle pressed={false} disabled aria-label="Italic">
              I
            </Toggle>
          </div>
        </Specimen>

        <Specimen label="Radio group" note="The group carries the name; each radio carries its label.">
          <RadioGroup value={mode} onValueChange={setMode} aria-label="Quality mode">
            <Radio value="auto">Auto</Radio>
            <Radio value="manual">Manual</Radio>
            <Radio value="off" disabled>
              Off (unavailable)
            </Radio>
          </RadioGroup>
        </Specimen>

        <Specimen label="Select">
          <Select value={quality} onValueChange={setQuality}>
            <SelectTrigger aria-label="Quality">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="2160">2160p</SelectItem>
              <SelectItem value="1080">1080p</SelectItem>
              <SelectItem value="720">720p</SelectItem>
              <SelectItem value="480" disabled>
                480p (unavailable)
              </SelectItem>
            </SelectContent>
          </Select>
        </Specimen>
      </Row>
    </>
  );
}

function Feedback() {
  return (
    <>
      <Row>
        <Specimen label="Progress" note="Determinate, and an indeterminate bar for work with no known end.">
          <div className="flex w-64 flex-col gap-3">
            <Progress value={24} label="Indexing" aria-label="24 percent" />
            <Progress value={68} variant="success" aria-label="68 percent" />
            <Progress value={null} aria-label="Working" />
          </div>
        </Specimen>

        <Specimen
          label="Status"
          note="Four states, each a fill and a foreground — never colour alone, so it survives a monochrome screen."
        >
          <div className="flex flex-col items-start gap-2">
            <StatusIndicator state="ready">Ready</StatusIndicator>
            <StatusIndicator state="scanning">Scanning</StatusIndicator>
            <StatusIndicator state="error">Failed</StatusIndicator>
            <StatusIndicator state="offline">Offline</StatusIndicator>
          </div>
        </Specimen>

        <Specimen label="Skeleton" note="What a card looks like before its data arrives.">
          <div className="flex w-48 flex-col gap-2">
            <Skeleton shape="block" className="h-24 w-full" />
            <Skeleton shape="text" />
            <Skeleton shape="text" className="w-2/3" />
            <div className="flex items-center gap-2">
              <Skeleton shape="circle" className="size-8" />
              <Skeleton shape="text" className="w-24" />
            </div>
          </div>
        </Specimen>
      </Row>

      <Specimen
        label="Empty state"
        note="The one component whose job is to be seen when there is nothing else to see."
        block
      >
        <EmptyState
          title="No media yet"
          description="Add a folder and Luma will index what is in it. Nothing leaves this device."
          action={<Button>Add a folder</Button>}
        />
      </Specimen>

      <Specimen
        label="Toasts"
        note="Queued per provider, not in module state — importing this package must not create global state, and a limit pushes the oldest out rather than stacking forever."
        block
      >
        <ToastProvider>
          <ToastButtons />
        </ToastProvider>
      </Specimen>
    </>
  );
}

/** Inside the provider, because `useToast` throws without one above it. */
function ToastButtons() {
  const { toast, dismissAll } = useToast();

  return (
    <div className="flex flex-wrap gap-3">
      <Button variant="secondary" onClick={() => toast({ title: "Added to the queue" })}>
        Info
      </Button>
      <Button
        variant="secondary"
        onClick={() => toast({ title: "Indexed 412 files", variant: "success" })}
      >
        Success
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          toast({
            title: "That codec is not supported",
            description: "The file plays without sound.",
            variant: "warning",
          })
        }
      >
        Warning
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          toast({
            title: "The folder could not be read",
            description: "Permission was denied.",
            variant: "danger",
          })
        }
      >
        Danger toast
      </Button>
      <Button
        variant="secondary"
        onClick={() => {
          // Four at once, which is the case the queue limit exists for.
          for (let index = 1; index <= 4; index += 1) {
            toast({ title: `Queued item ${String(index)}` });
          }
        }}
      >
        Four at once
      </Button>
      <Button variant="ghost" onClick={dismissAll}>
        Dismiss all
      </Button>
    </div>
  );
}

function Overlays() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [lastCommand, setLastCommand] = useState<string | null>(null);

  return (
    <>
      <Specimen
        label="Overlays"
        note="Dialog, drawer and bottom sheet are one component with three presentations; the names are honest about that rather than hiding it."
        block
      >
        <div className="flex flex-wrap gap-3">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="secondary">Dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogTitle>Remove this folder?</DialogTitle>
              <DialogDescription>
                The files stay where they are. Luma forgets it indexed them, and your watch
                positions are kept.
              </DialogDescription>
              <div className="flex justify-end gap-2">
                <Button variant="ghost">Cancel</Button>
                <Button variant="danger">Remove</Button>
              </div>
            </DialogContent>
          </Dialog>

          <Drawer>
            <DrawerTrigger asChild>
              <Button variant="secondary">Drawer</Button>
            </DrawerTrigger>
            <DrawerContent side="right">
              <DrawerTitle>Settings</DrawerTitle>
              <DrawerDescription>A panel that comes in from an edge.</DrawerDescription>
            </DrawerContent>
          </Drawer>

          <Popover>
            <PopoverTrigger asChild>
              <Button variant="secondary">Popover</Button>
            </PopoverTrigger>
            <PopoverContent>
              <p className="text-sm">Anchored to its trigger, dismissed by Escape or a click out.</p>
            </PopoverContent>
          </Popover>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary">Dropdown</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>Playback</DropdownMenuLabel>
              <DropdownMenuItem>Play next</DropdownMenuItem>
              <DropdownMenuItem>Add to queue</DropdownMenuItem>
              <DropdownMenuSeparator />
              {/* The destructive row is coloured by the caller, not by a
                  `variant` prop: the menu item has no variants, and inventing
                  one would be inventing a distinction the component does not
                  make. `text-danger` is the token, used as one. */}
              <DropdownMenuItem className="text-danger">
                Remove from library
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="secondary">Tooltip</Button>
              </TooltipTrigger>
              <TooltipContent>Shown on hover and on focus</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <Button variant="secondary" onClick={() => setPaletteOpen(true)}>
            Command palette
          </Button>
        </div>
        {/* The palette runs nothing: it reports what was chosen and the caller
            decides. That is the whole reason it takes `items` and `onSelect`
            rather than a registry of functions — which is also what keeps it out
            of `@luma/media-ui` and in a design system that knows nothing about
            players. */}
        <p className="w-full text-xs text-text-muted">
          last command: <span className="font-mono text-text">{lastCommand ?? "—"}</span>
        </p>
      </Specimen>

      {/*
        No global `Cmd/Ctrl+K` binding, by design: a design system that listened
        on `document` would install an unremappable shortcut firing inside every
        modal. The app owns `open` — here the button above is the app.
      */}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        items={COMMANDS}
        onSelect={(item) => {
          setPaletteOpen(false);
          setLastCommand(item.id);
        }}
        title="Commands"
        placeholder="Type a command"
        emptyMessage="Nothing matches that."
      />
    </>
  );
}

function Layout() {
  return (
    <>
      <Specimen label="Tabs" block>
        <Tabs defaultValue="library">
          <TabsList>
            <TabsTrigger value="library">Library</TabsTrigger>
            <TabsTrigger value="queue">Queue</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          <TabsContent value="library">Everything the scan found.</TabsContent>
          <TabsContent value="queue">What plays next.</TabsContent>
          <TabsContent value="settings">Preferences that survive a reload.</TabsContent>
        </Tabs>
      </Specimen>

      <div className="grid gap-4 lg:grid-cols-2">
        <Specimen label="Split pane" note="Drag the divider; the fraction is a pure function." block>
          {/* Exactly two children, as a tuple: a split pane with three panes is
              a different component, not a flexible one. */}
          <SplitPane className="h-40 w-full" dividerLabel="Resize panels">
            <div className="p-3 text-sm">First</div>
            <div className="p-3 text-sm">Second</div>
          </SplitPane>
        </Specimen>

        <Specimen
          label="Scroll area"
          note="A styled scrollbar that does not style the page's."
          block
        >
          <ScrollArea className="h-40 w-full" orientation="vertical">
            <div className="flex flex-col gap-2 pr-2">
              {Array.from({ length: 24 }, (_, index) => (
                <div key={index} className="rounded bg-surface-hover px-3 py-2 text-sm">
                  Row {index + 1}
                </div>
              ))}
            </div>
          </ScrollArea>
        </Specimen>
      </div>
    </>
  );
}
