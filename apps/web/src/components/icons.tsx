import type { LucideProps } from "lucide-react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileVideo,
  Film,
  Folder,
  FolderPlus,
  Gauge,
  Globe,
  Heart,
  History,
  Image,
  Info,
  Keyboard,
  LayoutGrid,
  Link2,
  ListMusic,
  ListVideo,
  Monitor,
  Moon,
  MoreHorizontal,
  Music,
  PanelLeft,
  PanelRight,
  Pin,
  PlayCircle,
  Plus,
  RefreshCw,
  Repeat,
  RotateCw,
  Rows3,
  Search,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Subtitles,
  Sun,
  Trash2,
  Upload,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export type IconProps = LucideProps;

const DEFAULT_SIZE = 18;
const DEFAULT_STROKE = 1.75;

function withDefaults(props: IconProps): LucideProps {
  return {
    size: DEFAULT_SIZE,
    strokeWidth: DEFAULT_STROKE,
    "aria-hidden": true,
    ...props,
  };
}

export function LibraryIcon(props: IconProps) {
  return <LayoutGrid {...withDefaults(props)} />;
}

export function ClockIcon(props: IconProps) {
  return <Clock {...withDefaults(props)} />;
}

export function HeartIcon({
  filled = false,
  ...props
}: IconProps & { readonly filled?: boolean }) {
  return <Heart {...withDefaults(props)} fill={filled ? "currentColor" : "none"} />;
}

export function ListMusicIcon(props: IconProps) {
  return <ListMusic {...withDefaults(props)} />;
}

export function HistoryIcon(props: IconProps) {
  return <History {...withDefaults(props)} />;
}

export function PlayCircleIcon(props: IconProps) {
  return <PlayCircle {...withDefaults(props)} />;
}

export function SettingsIcon(props: IconProps) {
  return <Settings {...withDefaults(props)} />;
}

export function FolderIcon(props: IconProps) {
  return <Folder {...withDefaults(props)} />;
}

export function FolderPlusIcon(props: IconProps) {
  return <FolderPlus {...withDefaults(props)} />;
}

export function FileVideoIcon(props: IconProps) {
  return <FileVideo {...withDefaults(props)} />;
}

export function LinkIcon(props: IconProps) {
  return <Link2 {...withDefaults(props)} />;
}

export function SearchIcon(props: IconProps) {
  return <Search {...withDefaults(props)} />;
}

export function QueueIcon(props: IconProps) {
  return <ListVideo {...withDefaults(props)} />;
}

export function PinIcon(props: IconProps) {
  return <Pin {...withDefaults(props)} />;
}

export function SubtitlesIcon(props: IconProps) {
  return <Subtitles {...withDefaults(props)} />;
}

export function InfoIcon(props: IconProps) {
  return <Info {...withDefaults(props)} />;
}

export function KeyboardIcon(props: IconProps) {
  return <Keyboard {...withDefaults(props)} />;
}

export function SidebarIcon(props: IconProps) {
  return <PanelLeft {...withDefaults(props)} />;
}

export function PanelRightIcon(props: IconProps) {
  return <PanelRight {...withDefaults(props)} />;
}

export function GridIcon(props: IconProps) {
  return <LayoutGrid {...withDefaults(props)} />;
}

export function RowsIcon(props: IconProps) {
  return <Rows3 {...withDefaults(props)} />;
}

export function MoreHorizontalIcon(props: IconProps) {
  return <MoreHorizontal {...withDefaults(props)} />;
}

export function TrashIcon(props: IconProps) {
  return <Trash2 {...withDefaults(props)} />;
}

export function DownloadIcon(props: IconProps) {
  return <Download {...withDefaults(props)} />;
}

export function UploadIcon(props: IconProps) {
  return <Upload {...withDefaults(props)} />;
}

export function PlusIcon(props: IconProps) {
  return <Plus {...withDefaults(props)} />;
}

export function RepeatIcon(props: IconProps) {
  return <Repeat {...withDefaults(props)} />;
}

export function ShuffleIcon(props: IconProps) {
  return <Shuffle {...withDefaults(props)} />;
}

export function MusicIcon(props: IconProps) {
  return <Music {...withDefaults(props)} />;
}

export function FilmIcon(props: IconProps) {
  return <Film {...withDefaults(props)} />;
}

export function GlobeIcon(props: IconProps) {
  return <Globe {...withDefaults(props)} />;
}

export function CheckIcon(props: IconProps) {
  return <Check {...withDefaults(props)} />;
}

export function CheckCircleIcon(props: IconProps) {
  return <CheckCircle2 {...withDefaults(props)} />;
}

export function AlertTriangleIcon(props: IconProps) {
  return <AlertTriangle {...withDefaults(props)} />;
}

export function ChevronLeftIcon(props: IconProps) {
  return <ChevronLeft {...withDefaults(props)} />;
}

export function ChevronUpIcon(props: IconProps) {
  return <ChevronUp {...withDefaults(props)} />;
}

export function ChevronDownIcon(props: IconProps) {
  return <ChevronDown {...withDefaults(props)} />;
}

export function RefreshIcon(props: IconProps) {
  return <RefreshCw {...withDefaults(props)} />;
}

export function CopyIcon(props: IconProps) {
  return <Copy {...withDefaults(props)} />;
}

export function SlidersIcon(props: IconProps) {
  return <SlidersHorizontal {...withDefaults(props)} />;
}

export function GaugeIcon(props: IconProps) {
  return <Gauge {...withDefaults(props)} />;
}

export function RotateIcon(props: IconProps) {
  return <RotateCw {...withDefaults(props)} />;
}

export function VolumeIcon(props: IconProps) {
  return <Volume2 {...withDefaults(props)} />;
}

export function ChaptersIcon(props: IconProps) {
  return <BookOpen {...withDefaults(props)} />;
}

export function CloseIcon(props: IconProps) {
  return <X {...withDefaults(props)} />;
}

export function SunIcon(props: IconProps) {
  return <Sun {...withDefaults(props)} />;
}

export function MoonIcon(props: IconProps) {
  return <Moon {...withDefaults(props)} />;
}

export function MonitorIcon(props: IconProps) {
  return <Monitor {...withDefaults(props)} />;
}

export function ImageIcon(props: IconProps) {
  return <Image {...withDefaults(props)} />;
}

export function EyeIcon(props: IconProps) {
  return <Eye {...withDefaults(props)} />;
}

export function EyeOffIcon(props: IconProps) {
  return <EyeOff {...withDefaults(props)} />;
}

export function ZoomInIcon(props: IconProps) {
  return <ZoomIn {...withDefaults(props)} />;
}

export function ZoomOutIcon(props: IconProps) {
  return <ZoomOut {...withDefaults(props)} />;
}
