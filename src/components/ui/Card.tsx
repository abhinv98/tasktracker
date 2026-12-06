interface CardProps {
  children: React.ReactNode;
  className?: string;
  hover?: boolean;
  onClick?: () => void;
  style?: React.CSSProperties;
  accent?: "admin" | "manager" | "employee" | "none";
  /** The id a link's ?open= names this card by (lib/useOpenParam.ts). */
  openId?: string;
}

const accentColors: Record<string, string> = {
  admin: "var(--accent-admin)",
  manager: "var(--accent-manager)",
  employee: "var(--accent-employee)",
};

export function Card({
  children,
  className = "",
  hover = false,
  onClick,
  style,
  accent,
  openId,
}: CardProps) {
  const hasAccent = accent && accent !== "none";
  const accentColor = hasAccent ? accentColors[accent] : undefined;

  return (
    <div
      data-open-id={openId}
      className={`
        relative bg-white rounded-lg border border-[var(--border)]
        p-4 transition-all duration-150
        ${hover || onClick ? "hover:border-[var(--border-strong)] cursor-pointer" : ""}
        ${className}
      `}
      style={{
        // A full hairline in the accent hue rather than a thick left stripe —
        // same signal, without the tacked-on accent bar.
        ...(hasAccent && accentColor ? { borderColor: accentColor } : {}),
        ...style,
      }}
      onClick={onClick}
    >
      {children}
    </div>
  );
}
