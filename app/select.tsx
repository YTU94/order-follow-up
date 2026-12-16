import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";

type SelectProps = Omit<ComponentProps<"select">, "multiple" | "size"> & {
  variant?: "field" | "filter";
};

// Leave value, labels, form participation and touch/keyboard behavior on the native control.
export function Select({ variant = "field", ...props }: SelectProps) {
  return <span className={`select-control select-${variant}`}>
    <select {...props} />
    <ChevronDown size={16} strokeWidth={1.9} aria-hidden="true" />
  </span>;
}
