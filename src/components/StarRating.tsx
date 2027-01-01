import { StarIcon } from "./icons";

/** Your own rating; tapping the current star again clears it. */
export default function StarRating({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (rating: number | null) => void;
}) {
  return (
    <div role="group" aria-label="Your rating" className="-ml-2 flex w-full max-w-50">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          onClick={() => onChange(n === value ? null : n)}
          aria-label={n === value ? "Clear rating" : `Rate ${n} of 5`}
          aria-pressed={n === value}
          className={`flex min-w-0 flex-1 justify-center py-2 ${n <= (value ?? 0) ? "text-orange-500" : "text-zinc-700 hover:text-zinc-500"}`}
        >
          <StarIcon width={22} height={22} />
        </button>
      ))}
    </div>
  );
}
