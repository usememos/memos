import { Badge, Button, Link } from "@usememos/ui";
import { BookOpenIcon, BookOpenTextIcon, CodeXmlIcon, GitForkIcon, GlobeIcon, HeartIcon, ScissorsIcon } from "lucide-react";
import { useState } from "react";
import AboutLandscape from "@/components/AboutLandscape";
import MemosLogo from "@/components/MemosLogo";
import { WelcomeGuideDialog } from "@/components/WelcomeGuide";
import { useInstance } from "@/contexts/InstanceContext";
import {
  MEMOS_API_DOCUMENTATION_URL,
  MEMOS_DOCUMENTATION_URL,
  MEMOS_GITHUB_URL,
  MEMOS_WEBSITE_URL,
  WEB_CLIPPER_URL,
} from "@/lib/constants";
import { getReleaseTag } from "@/lib/release-version";
import { useTranslate } from "@/utils/i18n";

const Version = ({ version, commit }: { version: string; commit: string }) => {
  const t = useTranslate();
  const tag = getReleaseTag(version);
  const label = (
    <span className="font-mono tabular-nums wrap-anywhere">
      <span className="mu-visually-hidden">{t("common.version")} </span>
      {tag ?? version}
    </span>
  );
  // A development build links to its commit only when we have a real SHA.
  if (!tag && !/^[0-9a-f]{7,40}$/i.test(commit)) return label;
  const path = tag ? `releases/tag/${tag}` : `commit/${commit}`;
  return (
    <Link href={`${MEMOS_GITHUB_URL}/${path}`} external muted rel="noreferrer" className="inline-flex min-h-11 min-w-0 items-center gap-1">
      {label}
    </Link>
  );
};

const About = () => {
  const t = useTranslate();
  const { profile, generalSetting } = useInstance();
  const { customProfile } = generalSetting;
  const isCustomBranded = (customProfile?.title || "Memos") !== "Memos";
  const [guideOpen, setGuideOpen] = useState(false);

  const groups = [
    {
      title: t("common.resources"),
      links: [
        { label: t("about.documents"), href: MEMOS_DOCUMENTATION_URL, icon: BookOpenIcon },
        { label: t("about.web-clipper"), href: WEB_CLIPPER_URL, icon: ScissorsIcon },
        { label: t("about.api-docs"), href: MEMOS_API_DOCUMENTATION_URL, icon: CodeXmlIcon },
      ],
    },
    {
      title: t("about.project"),
      links: [
        { label: t("about.official-website"), href: MEMOS_WEBSITE_URL, icon: GlobeIcon },
        { label: t("about.github-repository"), href: MEMOS_GITHUB_URL, icon: GitForkIcon },
        { label: t("about.sponsor"), href: "https://github.com/sponsors/usememos", icon: HeartIcon },
      ],
    },
  ];

  return (
    <section className="min-h-full w-full">
      <div className="@container mx-auto w-full max-w-[44rem] pt-4 sm:pt-12">
        <header className="relative isolate flex min-h-48 flex-col gap-2 overflow-hidden rounded-mu-xl px-6 py-5 @min-[30rem]:justify-center @min-[30rem]:gap-3 @min-[34rem]:px-9">
          <AboutLandscape />
          <MemosLogo as="h1" size="hero" className="@min-[30rem]:max-w-[60%]" />
          {customProfile?.description ? (
            <p className="pb-20 mu-body text-pretty wrap-anywhere @min-[30rem]:max-w-[54%] @min-[30rem]:pb-0">
              {customProfile.description}
            </p>
          ) : (
            <p className="max-w-56 mu-heading text-balance @max-[27rem]:pb-14">Simple note-taking for your everyday thoughts.</p>
          )}
        </header>

        <p className="mt-5 max-w-prose mu-body text-pretty text-mu-text-secondary">{t("about.description")}</p>
        <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {!profile.demo && (
            <Button
              variant="neutral"
              icon={<BookOpenTextIcon />}
              onClick={() => setGuideOpen(true)}
              className="relative before:absolute before:inset-x-0 before:top-1/2 before:h-11 before:-translate-y-1/2"
            >
              {t("welcome.reopen")}
            </Button>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 mu-caption text-mu-text-secondary">
            {isCustomBranded && <span>{t("about.powered-by")}</span>}
            {profile.version && <Version version={profile.version} commit={profile.commit} />}
            {profile.demo && (
              <Badge size="xs" tone="warning">
                {t("about.demo")}
              </Badge>
            )}
          </div>
        </div>

        <nav aria-label={t("about.project-links")} className="mt-5 grid gap-x-12 gap-y-4 @min-[34rem]:mt-7 @min-[34rem]:grid-cols-2">
          {groups.map(({ title, links }) => (
            <section key={title}>
              <h2 className="mb-1 border-b border-mu-line pb-2 mu-label text-mu-text-secondary">{title}</h2>
              <ul>
                {links.map(({ href, label, icon: Icon }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      external
                      muted
                      rel="noreferrer"
                      className="-mx-2 flex min-h-11 items-center gap-3 rounded-mu-md border border-transparent px-2 hover:bg-mu-hover hover:no-underline focus-visible:border-mu-focus active:bg-mu-selected"
                    >
                      <Icon className="mu-icon shrink-0" aria-hidden />
                      <span className="min-w-0 grow mu-label wrap-anywhere text-mu-text">{label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </div>
      <WelcomeGuideDialog open={guideOpen} onOpenChange={setGuideOpen} />
    </section>
  );
};

export default About;
