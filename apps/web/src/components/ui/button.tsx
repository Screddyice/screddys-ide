import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

const buttonVariants = cva(
  "[--control-icon-color:currentColor] relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-control-gap-regular whitespace-nowrap rounded-control-regular border font-medium text-base leading-none outline-none transition-[background-color,border-color,box-shadow,scale] [&:not([aria-haspopup]):not(:disabled):not([aria-disabled=true])]:will-change-[scale] [&:active:not([aria-haspopup])]:scale-[0.97] glass-specular pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 sm:text-sm [&_svg:not([class*='text-'])]:text-[var(--control-icon-color)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-control-regular gap-control-gap-small rounded-control-small px-control-pad-small text-xs [&_svg:not([class*='size-'])]:size-control-icon-small sm:h-control-small sm:rounded-control-small",
        default:
          "h-control-large gap-control-gap-large rounded-button px-control-pad-large [&_svg:not([class*='size-'])]:size-control-icon-large sm:h-control-regular sm:gap-control-gap-regular sm:rounded-control-regular sm:px-control-pad-regular sm:[&_svg:not([class*='size-'])]:size-control-icon-regular",
        icon: "size-control-large rounded-button sm:size-control-regular sm:rounded-control-regular",
        "icon-lg": "size-control-xl rounded-button sm:size-control-large",
        "icon-micro":
          "size-control-mini rounded-control-mini p-0 [&_svg:not([class*='size-'])]:size-control-icon-mini",
        "icon-tiny":
          "size-control-mini rounded-control-mini p-0 [&_svg:not([class*='size-'])]:size-control-icon-mini",
        "icon-sm":
          "size-control-regular rounded-control-regular sm:size-control-small sm:rounded-control-small",
        "icon-sm-pill": "size-control-regular rounded-button sm:size-control-small",
        "icon-xl":
          "size-control-xl rounded-button [&_svg:not([class*='size-'])]:size-control-icon-xl",
        "icon-xs":
          "size-control-small rounded-control-small sm:size-control-mini sm:rounded-control-mini not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-control-icon-small sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-control-icon-mini",
        lg: "h-control-large gap-control-gap-large rounded-button px-control-pad-large [&_svg:not([class*='size-'])]:size-control-icon-large sm:text-sm",
        micro:
          "h-control-mini gap-control-gap-mini rounded-control-mini px-control-pad-mini text-[11px] [&_svg:not([class*='size-'])]:size-control-icon-mini",
        multiline:
          "min-h-control-large rounded-button-multiline px-control-pad-large py-control-pad-small whitespace-normal sm:min-h-control-regular sm:px-control-pad-regular",
        sm: "h-control-regular gap-control-gap-regular rounded-control-regular px-control-pad-regular sm:h-control-small sm:gap-control-gap-small sm:rounded-control-small sm:px-control-pad-small sm:text-xs",
        "sm-pill":
          "h-control-regular gap-control-gap-regular rounded-button px-control-pad-regular sm:h-control-small sm:px-control-pad-small",
        "sm-multiline":
          "min-h-control-regular gap-control-gap-regular rounded-button-multiline px-control-pad-regular py-control-pad-mini whitespace-normal sm:min-h-control-small sm:px-control-pad-small",
        xl: "h-control-xl gap-control-gap-xl rounded-button px-control-pad-xl text-lg sm:text-base [&_svg:not([class*='size-'])]:size-control-icon-xl",
        xs: "h-control-small gap-control-gap-small rounded-control-small px-control-pad-small text-sm sm:h-control-mini sm:rounded-control-mini sm:px-control-pad-mini sm:text-xs [&_svg:not([class*='size-'])]:size-control-icon-small sm:[&_svg:not([class*='size-'])]:size-control-icon-mini",
      },
      variant: {
        default:
          "glass-tint text-primary-foreground shadow-glass [:disabled,:active,[data-pressed]]:shadow-none",
        destructive:
          "glass-tint [--glass-tint:var(--destructive)] text-white shadow-glass [:disabled,:active,[data-pressed]]:shadow-none",
        "destructive-outline":
          "glass-control text-destructive-foreground shadow-glass [:disabled,:active,[data-pressed]]:shadow-none [:hover,[data-pressed]]:border-destructive/32",
        ghost:
          "glass-ghost [--control-icon-color:var(--contrast-muted-foreground)] text-foreground",
        "ghost-muted":
          "glass-ghost [--control-icon-color:currentColor] text-muted-foreground [:hover,[data-pressed]]:text-foreground",
        "ghost-destructive":
          "glass-ghost [--control-icon-color:currentColor] text-muted-foreground [:hover,[data-pressed]]:text-destructive",
        glass:
          "glass-control [--control-icon-color:var(--contrast-muted-foreground)] text-foreground shadow-glass",
        link: "border-transparent before:hidden underline-offset-4 [:hover,[data-pressed]]:underline",
        "media-close":
          "[--control-icon-color:currentColor] border-transparent bg-black/65 text-white shadow-sm ring-1 ring-white/20 [:hover,[data-pressed]]:bg-black/80 focus-visible:ring-white",
        "media-navigation":
          "[--control-icon-color:currentColor] before:hidden absolute top-1/2 z-20 -translate-y-1/2 border-transparent text-white/90 [:hover,[data-pressed]]:bg-white/10 [:hover,[data-pressed]]:text-white focus-visible:ring-white focus-visible:ring-offset-transparent",
        outline:
          "glass-control [--control-icon-color:var(--contrast-muted-foreground)] text-foreground shadow-glass [:disabled,:active,[data-pressed]]:shadow-none",
        overlay: "border-transparent bg-black/70 text-white/65 [:hover,[data-pressed]]:bg-black/90",
        secondary: "glass-control text-secondary-foreground",
        "warning-outline":
          "glass-tint [--glass-tint:var(--warning-surface)] [--glass-tint-alpha:72%] border-warning/32 text-warning-foreground shadow-glass [:disabled,:active,[data-pressed]]:shadow-none [:hover,[data-pressed]]:border-warning/40",
      },
    },
  },
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  motion?: "default" | "none";
}

function Button({ className, variant, size, render, motion, ...props }: ButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const defaultProps = {
    className: cn(
      buttonVariants({ className, size, variant }),
      motion === "none" && "transition-none! duration-0! scale-100!",
    ),
    "data-slot": "button",
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export { Button, buttonVariants, type ButtonSize, type ButtonVariant };

const inlineButtonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium underline-offset-2 [text-align:var(--inline-button-text-align,center)] [white-space:var(--inline-button-white-space,nowrap)] hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-64",
  {
    defaultVariants: { tone: "default" },
    variants: {
      touchTarget: {
        padded: "pointer-coarse:min-h-11 pointer-coarse:px-1.5",
      },
      tone: {
        default: "text-foreground",
        muted: "text-muted-foreground hover:text-foreground",
        destructive: "text-destructive/80 hover:text-destructive",
        picker:
          "gap-1 text-foreground decoration-from-font underline-offset-4 data-popup-open:underline",
      },
    },
  },
);

export function InlineButton({
  className,
  tone,
  touchTarget,
  render,
  ...props
}: useRender.ComponentProps<"button"> & VariantProps<typeof inlineButtonVariants>) {
  const defaultProps = {
    className: cn(inlineButtonVariants({ tone, touchTarget }), className),
    "data-slot": "inline-button",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
