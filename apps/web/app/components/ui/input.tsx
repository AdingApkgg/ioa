import { Input as Primitive } from "@base-ui/react/input";
import { cn } from "../../lib/utils";
export function Input({
  className,
  ...props
}: Omit<Primitive.Props, "className"> & { className?: string }) {
  return (
    <Primitive
      data-slot="input"
      className={cn(
        "h-12 w-full rounded-xl border border-input bg-white px-4 text-base outline-none transition-shadow placeholder:text-slate-400 focus:border-ring focus:ring-3 focus:ring-ring/15",
        className,
      )}
      {...props}
    />
  );
}
