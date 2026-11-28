import { SITES, siteApp } from '../apps/CollegeSites.jsx';
import {
  Download,
  Globe,
  Folder,
  TerminalSquare,
  Calculator,
  StickyNote,
  Settings as SettingsIcon,
  Music4,
  Image as ImageIcon,
  FileText,
  Activity,
  House,
} from 'lucide-react';

export const APPS = [
  {
    id: 'dm',
    name: 'Download Manager',
    short: 'Downloads',
    icon: Download,
    gradient: ['#1fb6a6', '#0f7dde'],
    width: 1020,
    height: 660,
    minWidth: 720,
    minHeight: 480,
    defaultSize: { w: 1080, h: 700 },
  },
  {
    id: 'browser',
    name: 'CGC Browser',
    short: 'Browser',
    icon: Globe,
    gradient: ['#4facfe', '#00d4ff'],
    defaultSize: { w: 1000, h: 660 },
  },
  {
    id: 'files',
    name: 'File Explorer',
    short: 'Files',
    icon: Folder,
    gradient: ['#f7b733', '#fc4a1a'],
    defaultSize: { w: 900, h: 580 },
  },
  {
    id: 'notes',
    name: 'Sticky Notes',
    short: 'Notes',
    icon: StickyNote,
    gradient: ['#ffd86f', '#fc6262'],
    defaultSize: { w: 560, h: 520 },
  },
  {
    id: 'terminal',
    name: 'Terminal',
    short: 'Terminal',
    icon: TerminalSquare,
    gradient: ['#2b2f36', '#101317'],
    defaultSize: { w: 720, h: 460 },
  },
  {
    id: 'calculator',
    name: 'Calculator',
    short: 'Calculator',
    icon: Calculator,
    gradient: ['#8e9eab', '#5b6770'],
    defaultSize: { w: 340, h: 500 },
    minWidth: 300,
    minHeight: 420,
  },
  {
    id: 'music',
    name: 'Music',
    short: 'Music',
    icon: Music4,
    gradient: ['#ff5f6d', '#ffc371'],
    defaultSize: { w: 460, h: 600 },
  },
  {
    id: 'photos',
    name: 'Photos',
    short: 'Photos',
    icon: ImageIcon,
    gradient: ['#43e97b', '#38f9d7'],
    defaultSize: { w: 860, h: 600 },
  },
  {
    id: 'notepad',
    name: 'Notepad',
    short: 'Notepad',
    icon: FileText,
    gradient: ['#667eea', '#764ba2'],
    defaultSize: { w: 640, h: 520 },
  },
  {
    id: 'settings',
    name: 'Settings',
    short: 'Settings',
    icon: SettingsIcon,
    gradient: ['#8fa3b8', '#5d7285'],
    defaultSize: { w: 860, h: 620 },
  },
  // ---- the college sites, as their own apps (see apps/CollegeSites.jsx)
  siteApp(SITES.cyou),
  siteApp(SITES.bond),
  siteApp(SITES.cccd),
  {
    id: 'home',
    name: 'College Home',
    short: 'Home',
    icon: House,
    gradient: ['#4facfe', '#00d4ff'],
    defaultSize: { w: 820, h: 620 },
  },
  {
    id: 'monitor',
    name: 'Task Manager',
    short: 'Task Manager',
    icon: Activity,
    gradient: ['#11998e', '#38ef7d'],
    defaultSize: { w: 780, h: 560 },
  },
];

// The college sites live in their own module (they carry real URLs and content),
// but they are ordinary apps to the shell: dock, overview, Alt+Tab, `open`.
export { SITES, siteApp } from '../apps/CollegeSites.jsx';

export const APP_MAP = Object.fromEntries(APPS.map((a) => [a.id, a]));

export const WALLPAPERS = [
  { id: 'photo', label: 'Bloom', className: 'wp-photo' },
  { id: 'bloom', label: 'Aurora', className: 'wp-bloom' },
  { id: 'dusk', label: 'Dusk', className: 'wp-dusk' },
  { id: 'mint', label: 'Deep mint', className: 'wp-mint' },
  { id: 'graphite', label: 'Graphite', className: 'wp-graphite' },
];
