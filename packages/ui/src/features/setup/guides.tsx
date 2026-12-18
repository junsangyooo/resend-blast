import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { CLOUDFLARE_PERMISSIONS, type CloudflarePermission } from '@email-blast/api';
import { StepGuide } from '../../components/StepGuide';
import { Badge } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { ADD_DOMAIN_URL, USE_KEY, inTemplate, levelKey, optionalList, permissionList, tokenTemplateUrl } from './wizard';

/*
 * Guides used in setup and again in Settings › Domains: one component each, so both screens give the same steps.
 * Cloudflare's own labels (Domains, API Tokens, Account, Zone, Edit…) stay in English in both languages, as
 * Cloudflare's docs name them: each step also has a link that lands on that page.
 */

/** Permissions the template link cannot prefill: the person adds them in Cloudflare's token builder. */
export const MANUAL_PERMISSIONS = CLOUDFLARE_PERMISSIONS.filter((p) => !inTemplate(p));
/** Of those, the ones setup needs (the check fails without them); the rest are for one feature each. */
export const MANUAL_REQUIRED = MANUAL_PERMISSIONS.filter((p) => p.use === 'receiving');
const MANUAL_OPTIONAL = MANUAL_PERMISSIONS.filter((p) => p.use !== 'receiving');
const PREFILLED = CLOUDFLARE_PERMISSIONS.length - MANUAL_PERMISSIONS.length;
const TOKEN_NAME = 'Email Blast';

type T = ReturnType<typeof useT>['t'];
const scopeLabel = (s: string, t: T) => (s === 'account' ? t('setup.permission.account') : t('setup.permission.zone'));
/** The policies a list of permissions goes in, as Cloudflare's builder names them (Account, Zone). */
const scopesOf = (list: readonly CloudflarePermission[], t: T) => [...new Set(list.map((p) => scopeLabel(p.scope, t)))].join('·');

/** Every permission the token needs, with which ones the link fills in: checked before Create token. */
function PermissionTable() {
  const { t } = useT();
  return (
    <details className="group rounded-control text-body-sm">
      <summary className="flex cursor-pointer list-none items-center gap-tight text-label font-medium text-accent-hover">
        <ChevronRight size={14} className="transition-transform group-open:rotate-90" aria-hidden />
        {t('setup.cf.permissions', { n: CLOUDFLARE_PERMISSIONS.length })}
      </summary>
      <table className="mt-inline w-full border-collapse text-caption">
        <tbody>
          {CLOUDFLARE_PERMISSIONS.map((p) => (
            <tr key={p.group} className="border-b border-border-default last:border-b-0">
              <td className="py-tight pr-control">{scopeLabel(p.scope, t)}</td>
              <td className="py-tight pr-control font-medium">{p.group}</td>
              <td className="py-tight pr-control">{t(levelKey(p.level))}</td>
              <td className="py-tight text-right">
                {inTemplate(p) ? (
                  <span className="text-text-muted">{t('setup.cf.prefilled')}</span>
                ) : p.use === 'receiving' ? (
                  <Badge tone="warning">{t('setup.cf.manual')}</Badge>
                ) : (
                  <Badge>{`${t('setup.cf.optional')} · ${t(USE_KEY[p.use])}`}</Badge>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * Creating the app's Cloudflare token: the account, the template link, each row to add by hand, create, copy. The paste
 * field comes after it (TokenForm). `domain`: the domain the token must reach; null = any of the person's domains.
 */
export function CloudflareTokenGuide({ domain }: { domain: string | null }) {
  const { t } = useT();
  return (
    <StepGuide
      label={t('setup.cf.guide')}
      steps={[
        {
          text: domain ? t('setup.cf.step1', { domain }) : t('setup.cf.step1Any'),
          fact: domain ? t('setup.cf.step1Listed', { domain }) : t('setup.cf.step1Path'),
          link: { label: t('setup.cf.openHome'), url: ADD_DOMAIN_URL },
        },
        { text: t('setup.cf.step2'), fact: t('setup.cf.step2Fact', { name: TOKEN_NAME, n: PREFILLED }), link: { label: t('setup.cf.open'), url: tokenTemplateUrl(TOKEN_NAME) } },
        // The rows the link cannot fill, each as its own step: what to pick, in which policy, and what it costs to skip.
        ...(MANUAL_REQUIRED.length
          ? [{
              text: t('setup.cf.addRequired', { n: MANUAL_REQUIRED.length, list: permissionList(MANUAL_REQUIRED.map((p) => `${p.group} (${scopeLabel(p.scope, t)})`)) }),
              fact: t('setup.cf.addRequiredFact', { scopes: scopesOf(MANUAL_REQUIRED, t) }),
            }]
          : []),
        ...(MANUAL_OPTIONAL.length
          ? [{
              text: t('setup.cf.addOptional', { n: MANUAL_OPTIONAL.length, list: optionalList(MANUAL_OPTIONAL, t) }),
              fact: t('setup.cf.addOptionalFact', { scopes: scopesOf(MANUAL_OPTIONAL, t) }),
            }]
          : []),
        { text: t('setup.cf.step3', { n: CLOUDFLARE_PERMISSIONS.length }), fact: t('setup.cf.step3Fact'), more: <PermissionTable /> },
        { text: t('setup.cf.step4'), fact: t('setup.cf.step4Fact') },
      ]}
    />
  );
}

/**
 * Moving a domain's DNS to Cloudflare at its registrar: DNSSEC off first, then the zone's name servers (each with
 * its copy button), then check again. `wait`: how long it takes and what to do meanwhile, on this screen.
 */
export function DomainMoveGuide({ nameServers, wait, recheck }: { nameServers: readonly string[]; wait: string; recheck: ReactNode }) {
  const { t } = useT();
  return (
    <StepGuide
      label={t('setup.token.dnsSteps')}
      steps={[
        { text: t('setup.token.dnsStep.dnssec'), fact: t('setup.token.dnsStep.dnssecFact') },
        { text: t('setup.token.dnsStep.change'), fact: t('setup.token.dnsStep.changeFact'), copy: nameServers },
        { text: t('setup.token.dnsStep.recheck'), fact: wait, more: recheck },
      ]}
    />
  );
}
