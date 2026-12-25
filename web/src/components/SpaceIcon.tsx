import CustomIcon from "@/components/CustomIcon";
import { cn } from "@/lib/utils";
import type { Space_Icon } from "@/types/proto/api/space_service_pb";

// Padding reserves the same space around an emoji or SVG without a wrapper.
const styles = {
  inline: "text-base",
  badge: "mu-icon-xs text-xs",
  trigger: "size-5 text-xl",
  menu: "box-content mu-icon-xs p-1 text-sm text-mu-text",
  row: "box-content size-5 p-2 text-xl text-mu-text",
  heading: "box-content size-6 p-2.5 text-2xl text-mu-text",
} as const;

interface Props {
  icon?: Space_Icon;
  variant?: keyof typeof styles;
  className?: string;
}

const SpaceIcon = ({ icon, variant = "inline", className }: Props) => <CustomIcon icon={icon} className={cn(styles[variant], className)} />;

export default SpaceIcon;
