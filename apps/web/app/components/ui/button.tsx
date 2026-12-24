import { Button as Primitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

const variants = cva(
  "inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-55",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        outline: "border border-input bg-white text-foreground hover:bg-muted",
      },
      size: { default: "h-12", sm: "h-10 text-sm" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);
export function Button({
  className,
  variant,
  size,
  ...props
}: Omit<Primitive.Props, "className"> & VariantProps<typeof variants> & { className?: string }) {
  return (
    <Primitive
      data-slot="button"
      className={cn(variants({ variant, size }), className)}
      {...props}
    />
  );
}
