import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { CLOUDFLARE_PERMISSIONS, type CloudflarePermission } from '@email-blast/api';
import { StepGuide } from '../../components/StepGuide';
import { Badge } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { USE_KEY, inTemplate, levelKey, optionalList, permissionList, tokenTemplateUrl } from './wizard';
import accountPolicyPicture from './pictures/cf-policy-account.png';
import zonePolicyPicture from './pictures/cf-policy-zone.png';

/*
 * Guides used in setup and again in Settings › Domains: one component each, so both screens give the same steps.
 * Cloudflare's own labels (Zone policy, Account policy, Write, Continue to summary…) stay in English in both
 * languages, as the dashboard shows them.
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
/** The policies a list of permissions goes in, as the token builder titles them (Zone policy, Account policy). */
const policiesOf = (list: readonly CloudflarePermission[], t: T) =>
  [...new Set(list.map((p) => p.scope))].map((s) => (s === 'account' ? t('setup.permission.accountPolicy') : t('setup.permission.zonePolicy'))).join('·');
/**
 * The token builder as the template link opens it (Zone policy and Account policy filled in), with the pencil of
 * one policy marked. Cropped from a dashboard capture: no account name, email or ID in it.
 */
const POLICY_PICTURE = { zone: zonePolicyPicture, account: accountPolicyPicture };
const pictureOf = (list: readonly CloudflarePermission[], t: T) => (list[0] ? { src: POLICY_PICTURE[list[0].scope], alt: t('setup.cf.picture', { policies: policiesOf(list.slice(0, 1), t) }) } : undefined);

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
 * Creating the app's Cloudflare token: one link (the builder with every row it can fill), then each row to add by
 * hand with a picture of where, create, copy. The paste field comes after it (TokenForm). Which account holds the
 * domain is checked on the domain step, before this one.
 */
export function CloudflareTokenGuide() {
  const { t } = useT();
  return (
    <StepGuide
      label={t('setup.cf.guide')}
      steps={[
        { text: t('setup.cf.openStep'), fact: t('setup.cf.openFact', { name: TOKEN_NAME, n: PREFILLED }), link: { label: t('setup.cf.open'), url: tokenTemplateUrl(TOKEN_NAME) } },
        // The rows the link cannot fill, each as its own step: what to pick, in which policy, and what it costs to skip.
        ...(MANUAL_REQUIRED.length
          ? [{
              text: t('setup.cf.addRequired', { n: MANUAL_REQUIRED.length, list: permissionList(MANUAL_REQUIRED.map((p) => `${p.group} (${scopeLabel(p.scope, t)})`)) }),
              fact: t('setup.cf.addRequiredFact', { policies: policiesOf(MANUAL_REQUIRED, t) }),
              picture: pictureOf(MANUAL_REQUIRED, t),
            }]
          : []),
        ...(MANUAL_OPTIONAL.length
          ? [{
              text: t('setup.cf.addOptional', { n: MANUAL_OPTIONAL.length, list: optionalList(MANUAL_OPTIONAL, t) }),
              fact: t('setup.cf.addOptionalFact', { policies: policiesOf(MANUAL_OPTIONAL, t) }),
              picture: pictureOf(MANUAL_OPTIONAL, t),
            }]
          : []),
        { text: t('setup.cf.createStep', { n: CLOUDFLARE_PERMISSIONS.length }), fact: t('setup.cf.createFact'), more: <PermissionTable /> },
        { text: t('setup.cf.pasteStep'), fact: t('setup.cf.pasteFact') },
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
