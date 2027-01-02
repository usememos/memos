import type { CSSProperties } from "react";
import { useEffect, useRef } from "react";
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router-dom";
import AppSidebar, {
  MobileAppHeader,
  MobileAppSidebar,
  QuickFindDialog,
  SIDEBAR_WIDTH_VAR,
  SidebarResizeHandle,
  useSidebarWidth,
} from "@/components/AppSidebar";
import { AppSidebarProvider } from "@/contexts/AppSidebarContext";
import { GlobalMemoEditorProvider } from "@/contexts/GlobalMemoEditorContext";
import { useInstance } from "@/contexts/InstanceContext";
import { MemoFilterProvider, useMemoFilterContext } from "@/contexts/MemoFilterContext";
import { SpaceProvider } from "@/contexts/SpaceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import useMediaQuery from "@/hooks/useMediaQuery";
import { cn } from "@/lib/utils";
import { ROUTES, resolveCollectionRoute } from "@/router/routes";
import { InstanceAccessMode } from "@/types/proto/api/instance_service_pb";
import { buildAuthRoute, shouldGatePrivateInstance } from "@/utils/auth-redirect";
import { useTranslate } from "@/utils/i18n";

const MEMOS_DEPLOY_URL = "https://usememos.com/docs/deploy";

const DemoBanner = () => {
  const t = useTranslate();

  return (
    <div className="static w-full shrink-0 border-b border-mu-line bg-mu-well/70 px-4 py-2 mu-body text-mu-text-secondary sm:px-6 print:hidden">
      <div className="mx-auto flex max-w-5xl flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-center sm:gap-2">
        <span className="font-medium text-mu-text">{t("demo.banner-title")}</span>
        <span>{t("demo.banner-description")}</span>
        <a
          className="font-medium text-mu-accent underline-offset-4 hover:underline"
          href={MEMOS_DEPLOY_URL}
          target="_blank"
          rel="noreferrer"
        >
          {t("demo.deploy-link")}
        </a>
      </div>
    </div>
  );
};

const RootLayoutContent = () => {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const currentUser = useCurrentUser();
  const md = useMediaQuery("md");
  const { profile } = useInstance();
  const { removeFilter } = useMemoFilterContext();
  const { pathname } = location;
  // The map fills the viewport and scrolls inside itself, so the document must not.
  const fullBleed = resolveCollectionRoute(pathname).pathname.toLowerCase() === ROUTES.MAP;
  const prevPathnameRef = useRef<string | undefined>(undefined);
  const shellRef = useRef<HTMLDivElement>(null);
  const { width: sidebarWidth, minWidth, maxWidth, setWidth: setSidebarWidth } = useSidebarWidth();

  useEffect(() => {
    const prevPathname = prevPathnameRef.current;

    // When the route changes and there is no filter in the search params, remove all filters.
    if (prevPathname !== undefined && prevPathname !== pathname && !searchParams.has("filter")) {
      removeFilter(() => true);
    }

    prevPathnameRef.current = pathname;
  }, [pathname, searchParams, removeFilter]);

  // Anonymous visitors to private instances may only reach share links. Treat an
  // unspecified mode as private so a partial or older response cannot expose content.
  if (
    shouldGatePrivateInstance({
      isPrivateInstance: profile.accessMode !== InstanceAccessMode.PUBLIC,
      isAuthenticated: !!currentUser,
      pathname,
    })
  ) {
    const redirect = `${pathname}${location.search}${location.hash}`;
    return <Navigate to={buildAuthRoute({ redirect })} replace />;
  }

  return (
    <div
      ref={shellRef}
      className={cn("w-full bg-mu-canvas", fullBleed ? "h-dvh overflow-hidden" : "min-h-full")}
      style={{ [SIDEBAR_WIDTH_VAR]: `${sidebarWidth}px` } as CSSProperties}
    >
      <GlobalMemoEditorProvider container={shellRef}>
        {md && (
          <div className="fixed inset-y-0 start-0 z-30 w-(--app-sidebar-width) border-e border-mu-line/70 print:hidden">
            <AppSidebar />
            <SidebarResizeHandle
              width={sidebarWidth}
              minWidth={minWidth}
              maxWidth={maxWidth}
              onWidthChange={setSidebarWidth}
              targetRef={shellRef}
            />
          </div>
        )}
        <MobileAppSidebar />
        <main
          className={cn(
            "flex w-full min-w-0 flex-col items-center md:ps-(--app-sidebar-width) print:ps-0",
            fullBleed ? "h-full min-h-0" : "min-h-full",
          )}
        >
          <MobileAppHeader />
          {profile.demo && <DemoBanner />}
          <Outlet />
        </main>
        <QuickFindDialog />
      </GlobalMemoEditorProvider>
    </div>
  );
};

const RootLayout = () => (
  <SpaceProvider>
    <MemoFilterProvider>
      <AppSidebarProvider>
        <RootLayoutContent />
      </AppSidebarProvider>
    </MemoFilterProvider>
  </SpaceProvider>
);

export default RootLayout;
