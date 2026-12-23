const icons = {
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
  moon: "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
  settings:
    "M3 7h5m4 0h9M3 17h9m4 0h5M8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm4 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6",
  close: "m6 6 12 12M6 18 18 6",
  market:
    "M4 10v10h16V10M4 4h16l2 5a3.35 3.35 0 0 1-6.67 0 3.33 3.33 0 0 1-6.66 0A3.35 3.35 0 0 1 2 9L4 4Zm6 16v-5h4v5",
  pencil: "m4 16 12-12 4 4-12 12-5 1 1-5Zm10-10 4 4",
  chevron: "m9 6 6 6-6 6",
  search: "M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 6 5 5",
  more: "M5 12h.3M12 12h.3M19 12h.3",
  project:
    "M4 6h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM8 6V3h8v3M3 11h18m-10 0v2h2v-2",
  group: "M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM1 20a7 6 0 0 1 14 0M16 4a4 4 0 0 1 0 8m1 2a6 6 0 0 1 6 6",
  add: "M5 12h14M12 5v14",
  notes: "M5 3h14a1 1 0 0 1 1 1v11l-6 6H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm9 18v-6h6M8 8h8m-8 4h5",
  folder: "M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  send: "M12 20V4m-7 7 7-7 7 7",
  chat: "M12 3H5a2 2 0 0 0-2 2v16l4-4h12a2 2 0 0 0 2-2v-4M18 2v6m-3-3h6",
  menu: "M3 6h18M3 12h18M3 18h18",
  terminal: "m4 5 7 7-7 7m9-1h7",
};

export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden
      className="size-[18px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
