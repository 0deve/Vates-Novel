import { useState } from "react";

/** "New collection" button that turns into a name field in place. */
export default function NewCollection({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState<string | null>(null);

  if (name === null)
    return (
      <button
        onClick={() => setName("")}
        className="rounded-full border border-dashed border-zinc-700 px-4 py-2 text-xs text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"
      >
        New collection
      </button>
    );
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void onCreate(name).then(() => setName(null));
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setName(null)}
        onBlur={() => !name.trim() && setName(null)}
        placeholder="Collection name"
        aria-label="Collection name"
        className="w-40 rounded-full border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs"
      />
      <button className="rounded-full bg-orange-600 px-4 py-2 text-xs font-medium hover:bg-orange-500">
        Add
      </button>
    </form>
  );
}
