import type { ComponentProps } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
        destructive:
          "bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/40",
        outline:
          "border bg-transparent shadow-xs hover:bg-accent hover:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // Below `lg` a worded button paints at 36 px and `tap-target` adds the 4 px per side
        // that makes 44 px of hit area (see `@/ui/touch`); the desktop heights are untouched,
        // and so is the desktop stacking context (the utility is scoped to `max-lg:` here).
        default: "h-8 px-3 py-1 has-[>svg]:px-2.5 max-lg:min-h-9 max-lg:tap-target",
        sm: "h-7 gap-1 px-2.5 has-[>svg]:px-2 max-lg:min-h-9 max-lg:tap-target",
        lg: "h-9 px-4 has-[>svg]:px-3 max-lg:tap-target",
        // A phone gets 36 px of ink and 44 px of hit area (`TOUCH_TARGET_ICON`), not a 44 px
        // painted square: the base no longer forces a phone height, so this is the size that shows.
        icon: "size-8 max-lg:size-9 tap-target",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
