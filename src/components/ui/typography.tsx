import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type Level = "h1" | "h2" | "h3";

const LEVEL_CLASS: Record<Level, string> = {
  h1: "text-2xl font-semibold tracking-tight text-foreground",
  h2: "text-xl font-semibold tracking-tight text-foreground",
  h3: "text-base font-semibold tracking-tight text-foreground",
};

export function Heading({
  level = "h1",
  className,
  children,
}: {
  level?: Level;
  className?: string;
  children: ReactNode;
}) {
  const Tag = level;
  return <Tag className={cn(LEVEL_CLASS[level], className)}>{children}</Tag>;
}

export function PageDescription({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>{children}</p>
  );
}

export function CardMeta({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>{children}</p>
  );
}

export function EmphasizedText({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <p className={cn("font-medium", className)}>{children}</p>;
}

export function Price({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <p className={cn("font-medium", className)}>{children}</p>;
}
