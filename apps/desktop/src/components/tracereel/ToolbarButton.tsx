import type { ButtonHTMLAttributes, ComponentType, ReactNode } from "react";
import { cx } from "@/utils/cx";

type IconComponent = ComponentType<{
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
}>;

export interface ToolbarButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconComponent;
  active?: boolean;
  tone?: "neutral" | "solid" | "outline";
  iconOnly?: boolean;
  children?: ReactNode;
}

/**
 * Strictly uniform 28px native desktop toolbar control (Linear / Zed / Orca discipline).
 * Guarantees identical height (h-7), 6px radius (rounded-md), hairline borders, and
 * calm monochrome hover states across every toolbar in the application.
 */
export function ToolbarButton({
  icon: Icon,
  active = false,
  tone = "neutral",
  iconOnly = false,
  className,
  children,
  disabled,
  type = "button",
  ...props
}: ToolbarButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={cx(
        "inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-caption-1-medium transition-colors duration-150",
        "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        "disabled:pointer-events-none disabled:opacity-40",
        iconOnly ? "w-7 px-0" : "px-2.5",
        tone === "neutral" &&
          (active
            ? "bg-background-tertiary-default text-text-primary"
            : "bg-transparent text-text-secondary hover:bg-background-tertiary-default/70 hover:text-text-primary"),
        tone === "outline" &&
          "border border-separator-border bg-background-primary-default text-text-primary hover:bg-background-secondary-hover",
        tone === "solid" &&
          "bg-text-primary text-background-full hover:opacity-90",
        className
      )}
      {...props}
    >
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      {!iconOnly && children}
    </button>
  );
}
