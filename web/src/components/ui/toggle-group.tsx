import * as React from "react"
import { type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui"

import { toggleVariants } from "@/components/ui/toggle"

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
  }
>({
  size: "default",
  variant: "default",
  spacing: 2,
  orientation: "horizontal",
})

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = "horizontal",
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
  }) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      style={{ "--gap": spacing } as React.CSSProperties}
      className={cn(
        "group/toggle-group flex w-fit flex-row flex-wrap items-center gap-[--spacing(var(--gap))] rounded-md data-vertical:flex-col data-vertical:items-stretch data-[spacing=0]:gap-[3px] data-[spacing=0]:border data-[spacing=0]:border-input data-[spacing=0]:bg-muted data-[spacing=0]:p-[3px] data-[spacing=0]:shadow-[inset_0_1px_3px_rgb(22_32_42/0.16)]",
        className
      )}
      {...props}
    >
      <ToggleGroupContext.Provider
        value={{ variant, size, spacing, orientation }}
      >
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext)

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        cn(
          "shrink-0",
          // A lever frame: every key carries a lamp; the chosen key is raised in ink and its lamp is lit.
          "group-data-[spacing=0]/toggle-group:min-h-[32px] group-data-[spacing=0]/toggle-group:gap-2 group-data-[spacing=0]/toggle-group:rounded-[4px] group-data-[spacing=0]/toggle-group:border-0 group-data-[spacing=0]/toggle-group:bg-transparent group-data-[spacing=0]/toggle-group:px-3 group-data-[spacing=0]/toggle-group:pt-[5px] group-data-[spacing=0]/toggle-group:pb-1",
          "group-data-[spacing=0]/toggle-group:before:size-[7px] group-data-[spacing=0]/toggle-group:before:shrink-0 group-data-[spacing=0]/toggle-group:before:rounded-full group-data-[spacing=0]/toggle-group:before:bg-foreground/15 group-data-[spacing=0]/toggle-group:before:shadow-[inset_0_1px_1px_rgb(0_0_0/0.25)] group-data-[spacing=0]/toggle-group:before:transition-[background-color,box-shadow] group-data-[spacing=0]/toggle-group:before:content-['']",
          "group-data-[spacing=0]/toggle-group:hover:not-disabled:data-[state=off]:bg-card/70",
          "group-data-[spacing=0]/toggle-group:data-[state=on]:bg-primary group-data-[spacing=0]/toggle-group:data-[state=on]:shadow-[inset_0_1px_0_rgb(255_255_255/0.14),inset_0_-2px_0_rgb(0_0_0/0.4),0_1px_2px_rgb(22_32_42/0.3)] group-data-[spacing=0]/toggle-group:data-[state=on]:before:bg-lamp group-data-[spacing=0]/toggle-group:data-[state=on]:before:shadow-[0_0_6px_1px_var(--lamp-caution)]"
        ),
        toggleVariants({
          variant: (context.spacing === 0 ? "default" : context.variant || variant),
          size: context.size || size,
        }),
        className
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  )
}

export { ToggleGroup, ToggleGroupItem }
