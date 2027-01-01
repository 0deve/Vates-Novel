import { useEffect, useState, type ReactNode } from "react";

interface Props {
  button: ReactNode;
  label?: string;
  disabled?: boolean;
  className: string;
  children: ReactNode;
}

/** A button that opens a small menu under itself; picking anything closes it. */
export default function MenuButton({ button, label, disabled, className, children }: Props) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className={className}
      >
        {button}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div
            onClick={() => setOpen(false)}
            className="absolute right-0 top-full z-20 mt-2 w-60 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 py-1 shadow-xl"
          >
            {children}
          </div>
        </>
      )}
    </div>
  );
}
