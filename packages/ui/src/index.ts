/**
 * `@luma/ui` — Luma's design system.
 *
 * Accessible, themeable React components that know nothing about Luma. No
 * player, no storage, no routing, no platform SDK, no media: this package is
 * meant to be liftable into an unrelated React project unchanged, and every
 * import that would prevent that is a bug the architecture tests catch.
 *
 * ## Using it
 *
 * ```ts
 * import "@luma/ui/styles.css";              // once, in the app entry
 * import { Button, Slider } from "@luma/ui";
 * ```
 *
 * The stylesheet is not optional and not imported by the components. A component
 * that imported its own CSS would make styles arrive in whatever order the
 * bundler happened to walk the module graph; having the app import one file is
 * what makes the cascade predictable.
 *
 * ## Why subpaths exist alongside this barrel
 *
 * Every component is reachable from its own subpath — `@luma/ui/button`,
 * `@luma/ui/dialog` — and the barrel re-exports the whole set. The subpaths are
 * the *supported* entry points for an application that cares about its bundle:
 * importing `{ Dialog }` from the root pulls in the module graph of everything
 * else the barrel touches, and a component that only ever appears in a settings
 * dialog should not be in the initial chunk of a player.
 *
 * The barrel is for tests, the showcase, and consumers who do not care. Both are
 * supported; neither is discouraged.
 *
 * ## What is not here
 *
 * No `MediaX` components — those are `@luma/media-ui`, which is allowed to know
 * what a timeline is and this package is not. No palette: the tokens package owns
 * the colours and the `data-theme` attribute, and this package only paints with
 * them. `useTheme` is state *about* the theme, not the theme itself — which is why
 * it is a hook here and not a value in there.
 */

export { cn } from "./lib/cn";

export { useControllableState } from "./hooks/use-controllable-state";
export type { ControllableStateOptions } from "./hooks/use-controllable-state";
export { useSyncedLayoutEffect } from "./hooks/use-synced-layout-effect";
export { useTheme } from "./hooks/use-theme";
export type { ThemeController, ThemeStore, UseThemeOptions } from "./hooks/use-theme";

export { Button, buttonVariants } from "./components/button/button";
export type { ButtonProps, ButtonSize, ButtonVariant } from "./components/button/button";
export { IconButton } from "./components/button/icon-button";
export type { IconButtonProps, IconButtonSize } from "./components/button/icon-button";

// --- overlays ---
//
// Dialog, Drawer and BottomSheet are one component with three presentations, and
// the names below are honest about that rather than hiding it: `DrawerTitle` *is*
// `DialogTitle`, so a drawer's heading is still `dialog-title` to a query, while
// its panel is `drawer-content` because the panel is the part that actually
// differs. Exported under both prefixes so a caller writes the name matching what
// they rendered and never has to know they are the same thing.
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./components/overlays/dialog";
export type { DialogContentProps } from "./components/overlays/dialog";
export {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "./components/overlays/drawer";
export type { DrawerSide } from "./components/overlays/drawer";
export {
  BottomSheet,
  BottomSheetClose,
  BottomSheetContent,
  BottomSheetDescription,
  BottomSheetTitle,
  BottomSheetTrigger,
} from "./components/overlays/bottom-sheet";
export type { BottomSheetContentProps } from "./components/overlays/bottom-sheet";

export {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./components/overlays/tooltip";
export type { TooltipProps, TooltipProviderProps } from "./components/overlays/tooltip";
export {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "./components/overlays/popover";

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/overlays/dropdown-menu";
export {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./components/overlays/context-menu";

// --- forms ---
//
// `sliderPartClasses` and `inputControlClasses` are exported for the same reason
// `buttonVariants` is: the sibling components that build on them must share one
// definition of what a track or a field looks like, and an export is the only
// way to share it that a compiler can check. Whether a caller ever uses them is
// their business.
export { Slider, sliderPartClasses } from "./components/slider/slider";
export { RangeSlider } from "./components/slider/range-slider";

export { Switch } from "./components/toggle/switch";
export type { SwitchProps } from "./components/toggle/switch";
export { Checkbox } from "./components/toggle/checkbox";
export type { CheckboxProps } from "./components/toggle/checkbox";
export { Radio, RadioGroup } from "./components/toggle/radio";
export type { RadioGroupProps, RadioProps } from "./components/toggle/radio";
export { Toggle } from "./components/toggle/toggle";
export type { ToggleSize } from "./components/toggle/toggle";

export { TextField, inputControlClasses } from "./components/input/text-field";
export type { TextFieldProps } from "./components/input/text-field";
export { SearchField } from "./components/input/search-field";

// --- feedback ---
//
// `ToastProvider` renders its own viewport rather than portalling one, so there
// is one element to mount and no assumption about `document.body`. The queue is
// per-provider and not a module-level singleton: this package has to be liftable
// into an unrelated React app, and importing it must not create global state.
// `DEFAULT_TOAST_LIMIT` and `DEFAULT_TOAST_DURATION` are exported because a
// caller that disagrees with either should be able to say so by name.
export { EmptyState } from "./components/feedback/empty-state";
export { Progress } from "./components/feedback/progress";
export type { ProgressVariant } from "./components/feedback/progress";
export { Skeleton } from "./components/feedback/skeleton";
export type { SkeletonShape } from "./components/feedback/skeleton";
export { StatusIndicator } from "./components/feedback/status-indicator";
export type { StatusState } from "./components/feedback/status-indicator";
export {
  DEFAULT_TOAST_DURATION,
  DEFAULT_TOAST_LIMIT,
  Toast,
  ToastProvider,
  ToastViewport,
  useToast,
} from "./components/feedback/toast";
export type { ToastVariant, ToastViewportProps } from "./components/feedback/toast";

// --- structure and navigation ---
//
// The layout components export their arithmetic — `buildLayout`, `anchorAt`,
// `splitFractionFromDrag` and the rest of `virtual-list`'s seven pure functions.
// Those are not re-exported here on purpose. They are exported *by their module*
// so they can be tested as a table, which is a different thing from being part
// of the design system's supported surface, and a barrel that published them
// would freeze arithmetic that should be free to change. The components are the
// API; the subpath is there for anyone who genuinely wants the maths.
export { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/tabs/tabs";

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./components/select/select";
export type { SelectContentProps, SelectSize } from "./components/select/select";

// `CommandPalette` has no global `Cmd/Ctrl+K` binding on purpose: a design system
// that listened on `document` would install an unremappable shortcut firing
// inside every modal. The app owns `open` and decides what opens it.
export { CommandPalette } from "./components/command/command-palette";
export type {
  CommandGroup,
  CommandItem,
  CommandPaletteProps,
} from "./components/command/command-palette";

export { ScrollArea } from "./components/layout/scroll-area";
export type { ScrollAreaOrientation } from "./components/layout/scroll-area";
export { SplitPane } from "./components/layout/split-pane";
export type { SplitDirection } from "./components/layout/split-pane";
export { ResizablePanel } from "./components/layout/resizable-panel";
export { VirtualList } from "./components/layout/virtual-list";
