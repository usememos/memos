import { type ComponentType } from "react";
import AccessTokenSection from "@/components/Settings/AccessTokenSection";
import AISection from "@/components/Settings/AISection";
import InstanceSection from "@/components/Settings/InstanceSection";
import MemberSection from "@/components/Settings/MemberSection";
import MemoExportSection from "@/components/Settings/MemoExportSection";
import MemoRelatedSettings from "@/components/Settings/MemoRelatedSettings";
import MyAccountSection from "@/components/Settings/MyAccountSection";
import NotificationSection from "@/components/Settings/NotificationSection";
import PreferencesSection from "@/components/Settings/PreferencesSection";
import ResourceStatsSection from "@/components/Settings/ResourceStatsSection";
import SpacesSection from "@/components/Settings/SpacesSection";
import SSOSection from "@/components/Settings/SSOSection";
import StorageSection from "@/components/Settings/StorageSection";
import { type SettingSectionKey } from "@/components/Settings/settingSections";
import TagsSection from "@/components/Settings/TagsSection";
import WebhookSection from "@/components/Settings/WebhookSection";

// Section key -> rendered component. Kept separate from ./settingSections on
// purpose: the sidebar imports the metadata registry on every page, and
// importing the components there would drag all of them into the entry
// bundle. Only the (lazy) Settings page imports this map.
export const SETTING_SECTION_COMPONENTS: Record<SettingSectionKey, ComponentType> = {
  "my-account": MyAccountSection,
  spaces: SpacesSection,
  "access-token": AccessTokenSection,
  preference: PreferencesSection,
  webhook: WebhookSection,
  member: MemberSection,
  system: InstanceSection,
  memo: MemoRelatedSettings,
  tags: TagsSection,
  "memo-export": MemoExportSection,
  storage: StorageSection,
  notification: NotificationSection,
  sso: SSOSection,
  ai: AISection,
  "resource-stats": ResourceStatsSection,
};
