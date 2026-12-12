import {
  ActivityIcon,
  BanknoteIcon,
  BotIcon,
  BriefcaseIcon,
  Building2Icon,
  CableIcon,
  ChartColumnIcon,
  CircleAlertIcon,
  CogIcon,
  ContactIcon,
  CrosshairIcon,
  DicesIcon,
  FileSignatureIcon,
  FolderOpenIcon,
  HandshakeIcon,
  KeyRoundIcon,
  LandmarkIcon,
  ListChecksIcon,
  MailIcon,
  MegaphoneIcon,
  MessagesSquareIcon,
  PlugZapIcon,
  RadarIcon,
  ReceiptTextIcon,
  ScaleIcon,
  ShieldCheckIcon,
  SigmaIcon,
  SplitIcon,
  StarIcon,
  TagsIcon,
  UserIcon,
  UsersIcon,
  WebhookIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import type { ActorType } from "@/lib/events/envelope";

/** Who did something: a person, automation, the system, a webhook or AI. */
export const ACTOR_ICONS: Record<ActorType, LucideIcon> = {
  user: UserIcon,
  automation: WorkflowIcon,
  system: CogIcon,
  webhook: WebhookIcon,
  ai: BotIcon,
};

/*
 * An icon for each event or audit domain (the part of "case.submitted" or
 * "review_cases" before the first dot or underscore). Icons only decorate:
 * the event name is always shown as text beside them.
 */
const DOMAIN_ICONS: Record<string, LucideIcon> = {
  agreement: FileSignatureIcon,
  agreements: FileSignatureIcon,
  ai: BotIcon,
  authorisation: KeyRoundIcon,
  automation: WorkflowIcon,
  banking: LandmarkIcon,
  bank: LandmarkIcon,
  business: Building2Icon,
  businesses: Building2Icon,
  campaign: MegaphoneIcon,
  campaigns: MegaphoneIcon,
  case: FolderOpenIcon,
  review: StarIcon,
  reviews: StarIcon,
  circuit: CableIcon,
  client: BriefcaseIcon,
  clients: BriefcaseIcon,
  compliance: ShieldCheckIcon,
  suppression: ShieldCheckIcon,
  contact: ContactIcon,
  contacts: ContactIcon,
  conversation: MessagesSquareIcon,
  inbound: MessagesSquareIcon,
  discovery: RadarIcon,
  email: MailIcon,
  sending: MailIcon,
  exception: CircleAlertIcon,
  exceptions: CircleAlertIcon,
  experiment: SplitIcon,
  experiments: SplitIcon,
  forecast: DicesIcon,
  invoice: ReceiptTextIcon,
  invoices: ReceiptTextIcon,
  job: ListChecksIcon,
  jobs: ListChecksIcon,
  dead: ListChecksIcon,
  membership: UsersIcon,
  memberships: UsersIcon,
  negotiation: HandshakeIcon,
  negotiations: HandshakeIcon,
  opportunity: CrosshairIcon,
  opportunities: CrosshairIcon,
  organisation: CogIcon,
  organisations: CogIcon,
  payment: BanknoteIcon,
  payments: BanknoteIcon,
  pricing: TagsIcon,
  quote: TagsIcon,
  quotes: TagsIcon,
  provider: PlugZapIcon,
  providers: PlugZapIcon,
  scoring: SigmaIcon,
  statistics: ChartColumnIcon,
  system: CogIcon,
  terms: ScaleIcon,
  transaction: LandmarkIcon,
};

export function domainOf(value: string): string {
  return value.split(/[._]/)[0]?.toLowerCase() ?? value;
}

export function iconForDomain(value: string): LucideIcon {
  const key = value.toLowerCase();
  return DOMAIN_ICONS[key] ?? DOMAIN_ICONS[domainOf(value)] ?? ActivityIcon;
}
