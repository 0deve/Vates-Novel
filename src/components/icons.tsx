// Minimal geometric icon set; deliberate placeholders, all in one file.
// Swap any of these for custom icons without touching the pages that use them.
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;

const base = (props: P) => ({
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "currentColor",
  "aria-hidden": true,
  ...props,
});

export const PlayIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M8 5v14l11-7z" />
  </svg>
);

export const PauseIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
  </svg>
);

export const PrevIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M6 5h2v14H6zM20 5v14l-10-7z" />
  </svg>
);

export const NextIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M16 5h2v14h-2zM4 5v14l10-7z" />
  </svg>
);

export const DownloadIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M11 4h2v8.2l3.1-3.1 1.4 1.4L12 16 6.5 10.5l1.4-1.4L11 12.2zM5 18h14v2H5z" />
  </svg>
);

export const CheckIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 12-12L20.1 5.6z" />
  </svg>
);

export const HeadphonesIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M12 3a9 9 0 0 0-9 9v6a2 2 0 0 0 2 2h2v-8H5v-0a7 7 0 0 1 14 0h-2v8h2a2 2 0 0 0 2-2v-6a9 9 0 0 0-9-9z" />
  </svg>
);

export const MoreIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M7 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM21 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0z" />
  </svg>
);

export const ListIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M4 6h16v2H4zM4 11h16v2H4zM4 16h16v2H4z" />
  </svg>
);

export const MoonIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" />
  </svg>
);

export const BooksIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M3 4h4v16H3zM9 4h4v16H9zM15.2 5l3.6-1 3.7 15.2-3.6 1z" />
  </svg>
);

export const ChartIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M4 12h4v8H4zM10 4h4v16h-4zM16 8h4v12h-4z" />
  </svg>
);

export const BookmarkIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M6 3h12v18l-6-4-6 4z" />
  </svg>
);

export const SearchIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M10 3a7 7 0 1 0 4.2 12.6l5.1 5.1 1.4-1.4-5.1-5.1A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z" />
  </svg>
);

export const CloseIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z" />
  </svg>
);

export const ChevronUpIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="m12 8 7 7-1.4 1.4-5.6-5.6-5.6 5.6L5 15z" />
  </svg>
);

export const ChevronDownIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="m12 16-7-7 1.4-1.4 5.6 5.6 5.6-5.6L19 9z" />
  </svg>
);

export const TuneIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M4 6h9v2H4zM17 6h3v2h-3zM13 5h2v4h-2zM4 11h3v2H4zM11 11h9v2h-9zM7 10h2v4H7zM4 16h11v2H4zM19 16h1v2h-1zM15 15h2v4h-2z" />
  </svg>
);

export const ExpandIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z" />
  </svg>
);

export const CollapseIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z" />
  </svg>
);

export const StarIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M12 2.5l2.9 6.2 6.8.8-5 4.7 1.3 6.7L12 17.5l-6 3.4 1.3-6.7-5-4.7 6.8-.8z" />
  </svg>
);

export const EditIcon = (props: P) => (
  <svg {...base(props)}>
    <path d="M3 17.2V21h3.8L17.8 10l-3.8-3.8zM20.7 7.1a1 1 0 0 0 0-1.4l-2.4-2.4a1 1 0 0 0-1.4 0l-1.9 1.9 3.8 3.8z" />
  </svg>
);
