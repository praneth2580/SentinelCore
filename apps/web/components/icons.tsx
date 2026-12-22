import type { SVGProps } from "react";

// A small stroke icon set (24px grid, 1.75 stroke), drawn for SentinelCore.
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 20, children, ...props }: IconProps & { children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      {children}
    </svg>
  );
}

/** The SentinelCore mark: a lens inside a shield. */
export function Mark({ size = 28, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" {...props}>
      <path d="M16 2.5 4.5 7v8.2c0 7 4.8 12.6 11.5 14.3 6.7-1.7 11.5-7.3 11.5-14.3V7L16 2.5Z"
            fill="var(--color-console-raised)" stroke="var(--color-bezel-strong)" strokeWidth="1.5" />
      <circle cx="16" cy="15" r="6" stroke="var(--color-phosphor)" strokeWidth="1.75" />
      <circle cx="16" cy="15" r="2.4" fill="var(--color-sodium)" />
    </svg>
  );
}

export const LiveIcon = (p: IconProps) => (
  <Icon {...p}><rect x="3" y="4" width="8" height="7" rx="1" /><rect x="13" y="4" width="8" height="7" rx="1" />
    <rect x="3" y="13" width="8" height="7" rx="1" /><rect x="13" y="13" width="8" height="7" rx="1" /></Icon>
);
export const MapIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></Icon>
);
export const RecordingsIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Icon>
);
export const CameraIcon = (p: IconProps) => (
  <Icon {...p}><path d="M3 8.5 15.5 5l1.5 5.5L4.5 14 3 8.5Z" /><path d="m17 8 3.5-1v5L17 11" /><path d="M8 13.5V19h-3" /></Icon>
);
export const UsersIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19c.6-3 2.9-4.8 5.5-4.8s4.9 1.8 5.5 4.8" />
    <path d="M15.5 5.6a3.2 3.2 0 0 1 0 6M17.5 14.6c1.6.6 2.7 2.2 3 4.4" /></Icon>
);
export const AuditIcon = (p: IconProps) => (
  <Icon {...p}><path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v14.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V5A1.5 1.5 0 0 1 7 3.5Z" />
    <path d="M9 8.5h6M9 12h6M9 15.5h3.5" /></Icon>
);
export const AccountIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="10" r="2.8" /><path d="M6.6 18.2c1.1-2 3-3.2 5.4-3.2s4.3 1.2 5.4 3.2" /></Icon>
);
export const SignOutIcon = (p: IconProps) => (
  <Icon {...p}><path d="M14 4.5H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1H14" /><path d="M10.5 12h9M16.5 8.5 20 12l-3.5 3.5" /></Icon>
);
export const MoreIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="5.5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18.5" cy="12" r="1.2" /></Icon>
);
export const PlusIcon = (p: IconProps) => <Icon {...p}><path d="M12 5v14M5 12h14" /></Icon>;
export const CloseIcon = (p: IconProps) => <Icon {...p}><path d="m6 6 12 12M18 6 6 18" /></Icon>;
export const SearchIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></Icon>
);
export const ExpandIcon = (p: IconProps) => (
  <Icon {...p}><path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5 13.5 10.5M4.5 19.5l6-6" /></Icon>
);
export const Grid1Icon = (p: IconProps) => <Icon {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /></Icon>;
export const Grid4Icon = LiveIcon;
export const Grid9Icon = (p: IconProps) => (
  <Icon {...p}>{[4, 10, 16].flatMap((y) => [4, 10, 16].map((x) => <rect key={`${x}${y}`} x={x} y={y} width="4" height="4" rx=".6" />))}</Icon>
);
export const PersonIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="12" cy="6" r="2.5" /><path d="M8.5 21v-6.5L7 14V10.5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2V14l-1.5.5V21" /></Icon>
);
export const MotionIcon = (p: IconProps) => (
  <Icon {...p}><path d="M4 12h3M4 7.5h5M4 16.5h5" /><circle cx="15.5" cy="12" r="4.5" /></Icon>
);
export const SignalIcon = (p: IconProps) => (
  <Icon {...p}><path d="M5 18a10 10 0 0 1 0-12M19 6a10 10 0 0 1 0 12M8.5 15a5 5 0 0 1 0-6M15.5 9a5 5 0 0 1 0 6" /><circle cx="12" cy="12" r="1.2" /></Icon>
);
export const NoSignalIcon = (p: IconProps) => (
  <Icon {...p}><path d="M5 18a10 10 0 0 1-1.6-9M8.5 15a5 5 0 0 1-.9-4.5M19 6a10 10 0 0 1 1.6 9M15.5 9a5 5 0 0 1 .9 4.5M3.5 3.5l17 17" /></Icon>
);
export const PinIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 13.5V21M8 3.5h8l-1 6 2.5 2.5v1.5h-11V12L9 9.5l-1-6Z" /></Icon>
);
export const ShieldIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 3 5 6v5.5c0 4.4 3 8.1 7 9.5 4-1.4 7-5.1 7-9.5V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></Icon>
);
export const KeyIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2" /></Icon>
);
export const CheckIcon = (p: IconProps) => <Icon {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></Icon>;
export const ChevronLeftIcon = (p: IconProps) => <Icon {...p}><path d="M14.5 5.5 8 12l6.5 6.5" /></Icon>;
export const ChevronRightIcon = (p: IconProps) => <Icon {...p}><path d="M9.5 5.5 16 12l-6.5 6.5" /></Icon>;
export const RefreshIcon = (p: IconProps) => (
  <Icon {...p}><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" /></Icon>
);
export const TrashIcon = (p: IconProps) => (
  <Icon {...p}><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5" /></Icon>
);
export const EditIcon = (p: IconProps) => (
  <Icon {...p}><path d="M4.5 19.5 5.3 16 15.8 5.5a1.8 1.8 0 0 1 2.7 2.7L8 18.7l-3.5.8Z" /></Icon>
);
export const BellIcon = (p: IconProps) => (
  <Icon {...p}><path d="M6 10a6 6 0 0 1 12 0c0 4.5 1.8 6 1.8 6H4.2S6 14.5 6 10Z" /><path d="M10 19.5a2.2 2.2 0 0 0 4 0" /></Icon>
);
export const PhoneIcon = (p: IconProps) => (
  <Icon {...p}><rect x="6.5" y="2.5" width="11" height="19" rx="2.2" /><path d="M10.5 18.5h3" /></Icon>
);
export const SendIcon = (p: IconProps) => (
  <Icon {...p}><path d="M21 3.5 3.5 10.6l6.6 2.8L21 3.5Z" /><path d="m10.1 13.4 2.8 6.6L21 3.5" /></Icon>
);
export const MailIcon = (p: IconProps) => (
  <Icon {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 6.5 8.5 6.5 8.5-6.5" /></Icon>
);
export const RadioIcon = (p: IconProps) => (
  <Icon {...p}><circle cx="12" cy="12" r="2" /><path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.4 18.6a9.3 9.3 0 0 1 0-13.2M18.6 5.4a9.3 9.3 0 0 1 0 13.2" /></Icon>
);
export const MoonIcon = (p: IconProps) => (
  <Icon {...p}><path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10Z" /></Icon>
);
export const CopyIcon = (p: IconProps) => (
  <Icon {...p}><rect x="8.5" y="8.5" width="12" height="12" rx="2" /><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></Icon>
);
export const OverviewIcon = (p: IconProps) => (
  <Icon {...p}><path d="M3.5 15.5a8.5 8.5 0 1 1 17 0" /><path d="m12 15.5 4-5" /><circle cx="12" cy="15.5" r="1.2" fill="currentColor" /><path d="M3.5 19.5h17" /></Icon>
);
export const ArrowUpIcon = (p: IconProps) => <Icon {...p}><path d="M12 19V5M6 11l6-6 6 6" /></Icon>;
export const ArrowDownIcon = (p: IconProps) => <Icon {...p}><path d="M12 5v14M6 13l6 6 6-6" /></Icon>;
export const DiskIcon = (p: IconProps) => (
  <Icon {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 14h18" /><circle cx="17" cy="16.5" r=".9" fill="currentColor" /></Icon>
);
export const ChipIcon = (p: IconProps) => (
  <Icon {...p}><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9.5 9.5h5v5h-5zM9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" /></Icon>
);
/** Safari's Share button, so the install steps match what's on screen. */
export const ShareIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 3v12M8 7l4-4 4 4" /><path d="M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2" /></Icon>
);
export const InstallIcon = (p: IconProps) => (
  <Icon {...p}><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M5 19h14" /></Icon>
);
export const OfflineIcon = (p: IconProps) => (
  <Icon {...p}><path d="M3 3l18 18" /><path d="M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4.2-2.5M12.9 9.1A10 10 0 0 1 19 12.9M2 9.3a15 15 0 0 1 4.3-2.8M10.6 5.1A15 15 0 0 1 22 9.3" /><path d="M12 20h.01" /></Icon>
);
