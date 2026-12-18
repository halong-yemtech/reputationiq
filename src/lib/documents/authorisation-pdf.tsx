import "server-only";

import path from "node:path";
import { Document, Font, Page, Path, Polygon, renderToBuffer, StyleSheet, Svg, Text, View } from "@react-pdf/renderer";
import { authorisationFileName, authorisationText, type AuthorisationSnapshot, type AuthorisationText } from "./authorisation";

/*
 * The letter of authorisation as an A4 PDF, laid out like the sample the owner
 * supplied: letterhead, title and order facts, the two parties, the Google
 * profile, the authorisation, the numbered reviews, how and when it was
 * granted, and our company in the footer of every page.
 */

const FONT_DIR = path.join(process.cwd(), "src/lib/documents/fonts");
const FAMILY = "Noto Sans";
let fontsRegistered = false;

function registerFonts() {
  if (fontsRegistered) return;
  Font.register({
    family: FAMILY,
    fonts: [
      { src: path.join(FONT_DIR, "NotoSans-Regular.ttf"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "NotoSans-Bold.ttf"), fontWeight: 700 },
    ],
  });
  // Whole words only: legal text reads badly with hyphenated line ends.
  Font.registerHyphenationCallback((word) => [word]);
  fontsRegistered = true;
}

const INK = "#0f294a";
const BODY = "#334155";
const MUTED = "#64748b";
const LINE = "#e2e8f0";
const EMERALD = "#10b981";
const EMERALD_STRONG = "#047857";
const EMERALD_SOFT = "#ecfdf5";
const PANEL = "#f8fafc";
const STAR_OFF = "#cbd5e1";
const STAR_ON = "#f59e0b";
// Set on each text style, always with a font size: inherited from a page or view, or without a font
// size, react-pdf misplaces render-prop text and doubles the spacing.
const LH = 1.45;

const s = StyleSheet.create({
  page: { fontFamily: FAMILY, fontSize: 9.5, color: BODY, paddingTop: 38, paddingBottom: 78, paddingHorizontal: 50 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  brandRow: { flexDirection: "row", alignItems: "center" },
  brandMark: { width: 16, height: 16, borderRadius: 4, backgroundColor: EMERALD, marginRight: 7 },
  brand: { fontSize: 15, fontWeight: 700, color: INK },
  headerRight: { textAlign: "right", fontSize: 8, color: MUTED, lineHeight: 1.4, maxWidth: 230 },
  headerRule: { height: 2, backgroundColor: EMERALD, marginTop: 10, marginBottom: 14 },
  // Test orders, previews and samples: never mistaken for a granted letter.
  testBanner: {
    borderWidth: 1,
    borderColor: "#f59e0b",
    backgroundColor: "#fffbeb",
    color: "#92400e",
    fontSize: 8.5,
    fontWeight: 700,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 3,
    marginBottom: 14,
  },
  title: { fontSize: 20, fontWeight: 700, color: INK, lineHeight: 1.2 },
  subtitle: { fontSize: 10.5, color: MUTED, marginTop: 2 },
  meta: { flexDirection: "row", marginTop: 10, marginBottom: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: LINE, paddingVertical: 6 },
  metaCell: { flex: 1 },
  label: { fontSize: 7, fontWeight: 700, color: MUTED, letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 2 },
  metaValue: { fontSize: 10, fontWeight: 700, color: INK },
  parties: { flexDirection: "row", marginBottom: 10 },
  party: { flex: 1, borderWidth: 1, borderColor: LINE, borderRadius: 4, paddingVertical: 8, paddingHorizontal: 10 },
  partyGap: { width: 12 },
  partyName: { fontSize: 10.5, fontWeight: 700, color: INK },
  partyLine: { fontSize: 9, lineHeight: LH, color: BODY },
  partyNote: { fontSize: 9, lineHeight: LH, color: MUTED, marginTop: 4 },
  profile: { borderLeftWidth: 3, borderLeftColor: EMERALD, backgroundColor: PANEL, paddingVertical: 7, paddingHorizontal: 10, marginBottom: 12 },
  profileName: { fontSize: 9.5, lineHeight: LH, color: BODY },
  profileUrl: { fontSize: 8, color: MUTED, marginTop: 1 },
  text: { fontSize: 9.5, lineHeight: LH },
  paragraph: { fontSize: 9.5, lineHeight: LH, marginBottom: 6 },
  strong: { fontWeight: 700, color: INK },
  sectionTitle: { fontSize: 7.5, fontWeight: 700, color: MUTED, letterSpacing: 0.8, textTransform: "uppercase", marginTop: 8, marginBottom: 4 },
  item: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: LINE, paddingVertical: 4 },
  itemNo: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: PANEL,
    borderWidth: 1,
    borderColor: LINE,
    fontSize: 8,
    fontWeight: 700,
    color: INK,
    textAlign: "center",
    paddingTop: 4,
    marginRight: 10,
  },
  itemBody: { flex: 1 },
  itemHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  itemAuthor: { fontSize: 9.5, fontWeight: 700, color: INK },
  itemMeta: { fontSize: 8.5, color: MUTED },
  itemId: { fontSize: 7, color: MUTED, marginTop: 2 },
  stars: { flexDirection: "row", alignItems: "center" },
  starsText: { fontSize: 8, color: MUTED, marginLeft: 4 },
  granted: { borderWidth: 1, borderColor: EMERALD, backgroundColor: EMERALD_SOFT, borderRadius: 4, paddingVertical: 9, paddingHorizontal: 12, marginTop: 12 },
  grantedHead: { flexDirection: "row", alignItems: "center", marginBottom: 3 },
  grantedTitle: { fontSize: 11, fontWeight: 700, color: EMERALD_STRONG, marginLeft: 6 },
  grantedRecord: { fontSize: 8, lineHeight: LH, color: MUTED, marginTop: 3 },
  footer: { position: "absolute", left: 50, right: 50, bottom: 26, borderTopWidth: 1, borderTopColor: LINE, paddingTop: 8 },
  footerCols: { flexDirection: "row" },
  footerCol: { flex: 1, fontSize: 7.5, color: MUTED, lineHeight: 1.4, paddingRight: 8 },
  footerStrong: { fontWeight: 700, color: BODY },
  pageNo: { position: "absolute", right: 50, bottom: 12, fontSize: 7, color: MUTED },
});

const STAR = "6,0.5 7.6,4.2 11.6,4.5 8.6,7.1 9.5,11 6,8.9 2.5,11 3.4,7.1 0.4,4.5 4.4,4.2";

function Stars({ rating }: { rating: number }) {
  return (
    <View style={s.stars}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Svg key={n} width={9} height={9} viewBox="0 0 12 12" style={{ marginLeft: 1 }}>
          <Polygon points={STAR} fill={n <= rating ? STAR_ON : STAR_OFF} />
        </Svg>
      ))}
      <Text style={s.starsText}>{`${rating} of 5`}</Text>
    </View>
  );
}

function Tick() {
  return (
    <Svg width={14} height={14} viewBox="0 0 24 24">
      <Path d="M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22z" fill={EMERALD} />
      <Path d="M6.5 12.5l3.5 3.5 7.5-8" stroke="#ffffff" strokeWidth={2.4} fill="none" />
    </Svg>
  );
}

function Footer({ t }: { t: AuthorisationText }) {
  const [name, ...rest] = t.footer.company;
  return (
    <View style={s.footer} fixed>
      <View style={s.footerCols}>
        <View style={s.footerCol}>
          {name ? <Text style={s.footerStrong}>{name}</Text> : null}
          {rest.map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </View>
        <View style={s.footerCol}>
          {t.footer.registration.map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </View>
        <View style={s.footerCol}>
          {t.footer.contact.map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </View>
      </View>
    </View>
  );
}

// Its own fixed element: a render prop inside the footer view stops the footer from printing.
function PageNumber() {
  return <Text style={s.pageNo} fixed render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />;
}

export function AuthorisationDocument({ snapshot }: { snapshot: AuthorisationSnapshot }) {
  const t = authorisationText(snapshot);
  const [agentName, ...agentRest] = t.agent.lines;
  const [principalName, ...principalRest] = t.principal.lines;
  return (
    <Document
      title={snapshot.mode === "letter" ? `${t.title} ${t.label}` : `${t.title} (${snapshot.mode})`}
      author={t.agent.lines[0]}
      subject={`${t.title} ${t.subtitle}`}
      creator={t.agent.lines[0]}
      producer={t.agent.lines[0]}
      language="en-AU"
    >
      <Page size="A4" style={s.page}>
        <Footer t={t} />
        <PageNumber />
        <View style={s.header} fixed>
          <View style={s.brandRow}>
            <View style={s.brandMark} />
            <Text style={s.brand}>{agentName}</Text>
          </View>
          <View style={s.headerRight}>
            {agentRest.map((line) => (
              <Text key={line}>{line}</Text>
            ))}
          </View>
        </View>
        <View style={s.headerRule} fixed />


        {t.notice ? <Text style={s.testBanner}>{t.notice}</Text> : null}

        <Text style={s.title}>{t.title}</Text>
        <Text style={s.subtitle}>{t.subtitle}</Text>

        <View style={s.meta}>
          <View style={s.metaCell}>
            <Text style={s.label}>Order</Text>
            <Text style={s.metaValue}>{t.label}</Text>
          </View>
          <View style={s.metaCell}>
            <Text style={s.label}>Granted on</Text>
            <Text style={s.metaValue}>{t.grantedOn}</Text>
          </View>
          <View style={s.metaCell}>
            <Text style={s.label}>Reviews</Text>
            <Text style={s.metaValue}>{String(t.items.length)}</Text>
          </View>
        </View>

        <View style={s.parties} wrap={false}>
          <View style={s.party}>
            <Text style={s.label}>Principal (the business)</Text>
            <Text style={s.partyName}>{principalName}</Text>
            {principalRest.map((line) => (
              <Text key={line} style={s.partyLine}>
                {line}
              </Text>
            ))}
            <Text style={s.partyNote}>{t.principal.representedBy}</Text>
          </View>
          <View style={s.partyGap} />
          <View style={s.party}>
            <Text style={s.label}>Authorised party</Text>
            <Text style={s.partyName}>{agentName}</Text>
            {agentRest.map((line) => (
              <Text key={line} style={s.partyLine}>
                {line}
              </Text>
            ))}
          </View>
        </View>

        <View style={s.profile} wrap={false}>
          <Text style={s.profileName}>
            Google Business Profile: <Text style={s.strong}>{t.profile.business}</Text>
          </Text>
          {t.profile.url ? <Text style={s.profileUrl}>{t.profile.url}</Text> : null}
        </View>

        <Text style={s.paragraph}>{t.authorisation}</Text>
        <Text style={s.paragraph}>{t.representation}</Text>
        <Text style={[s.paragraph, s.strong]}>{t.scope}</Text>

        <Text style={s.sectionTitle}>{`The reviews (${t.items.length})`}</Text>
        {t.items.map((item) => (
          <View key={item.position} style={s.item} wrap={false}>
            <Text style={s.itemNo}>{String(item.position)}</Text>
            <View style={s.itemBody}>
              <View style={s.itemHead}>
                <Text>
                  <Text style={s.itemAuthor}>{item.author}</Text>
                  <Text style={s.itemMeta}>{`  ·  ${item.date}`}</Text>
                </Text>
                <Stars rating={item.rating} />
              </View>
              <Text style={s.itemId}>{`Google review ID: ${item.reviewId}`}</Text>
            </View>
          </View>
        ))}

        <View style={s.granted} wrap={false}>
          <View style={s.grantedHead}>
            <Tick />
            <Text style={s.grantedTitle}>{t.grantedTitle}</Text>
          </View>
          <Text style={s.text}>{t.granted}</Text>
          <Text style={s.grantedRecord}>{t.record}</Text>
        </View>
      </Page>
    </Document>
  );
}

/** Renders the letter of authorisation for an order: the PDF bytes and its file name. */
export async function renderAuthorisationPdf(snapshot: AuthorisationSnapshot): Promise<{ bytes: Buffer; fileName: string }> {
  registerFonts();
  const bytes = await renderToBuffer(<AuthorisationDocument snapshot={snapshot} />);
  return { bytes, fileName: authorisationFileName(snapshot) };
}
