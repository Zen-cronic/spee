import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Chip } from '../components/Chip';
import { FocusButton } from '../focus';
import { FRENCH_PER_100, FRENCH_TITLE, frenchModel, HIDDEN_HELP, HIDDEN_LINE, type FrenchIn, type FrenchModel, type FrenchRow } from '../mirror/french';
import { C, F, habitHue, R, SP, SPLIT, T } from '../theme';
import { Empty } from './WeekView';

/**
 * French: your French this week against your own usual in the same setting (GET /api/french). The
 * paper card says where most of the week's French was and how much there was (or how many more
 * French words a comparison needs); the dark card gives each habit's comparison in words, with the
 * hub's rates beside it. With "hide my numbers" on, only the words show. How each habit is counted
 * (every word it counts, and its caveat) sits behind one button, Down from the tabs, then OK.
 */
export function FrenchView({ french }: { french: FrenchIn | null }) {
  const [how, setHow] = useState(false);
  if (!french) return <Empty text="Loading your French…" />;
  const m = frenchModel(french);
  return (
    <View style={styles.wrap} testID="view-french">
      <Summary m={m} />
      <View style={styles.side}>
        <View style={[styles.card, styles.habits]} testID={how ? 'french-how' : 'french-habits'}>
          <View style={styles.cardHead}>
            <Text style={styles.cardTitle} numberOfLines={1}>{how ? 'How each habit is counted' : 'Each habit, against your usual'}</Text>
            {!how && !m.hidden ? <Text style={styles.cardNote} numberOfLines={1}>{FRENCH_PER_100}</Text> : null}
          </View>
          {m.rows.map((r) => (how ? <HowRow key={r.key} r={r} /> : <HabitRow key={r.key} r={r} hidden={m.hidden} />))}
        </View>
        <View style={styles.foot}>
          <FocusButton id="french-how" row={1} col={0} small label={how ? 'Back to your week' : 'How habits are counted'} onPress={() => setHow(!how)} />
        </View>
      </View>
    </View>
  );
}

/** The paper card: the week's setting and size, or what a comparison still needs. */
function Summary({ m }: { m: FrenchModel }) {
  return (
    <View style={styles.hero} testID="french-summary">
      <Text style={styles.heroKicker}>{FRENCH_TITLE}</Text>
      {m.enough || m.hidden ? <Text style={styles.headline}>{m.headline}</Text> : null}
      {!m.enough && m.needed ? (
        <>
          <Text style={styles.heroNum} testID="french-needed">{m.needed}</Text>
          <Text style={styles.heroLabel}>{m.neededLabel}</Text>
          {m.soFar ? <Text style={styles.soFar}>{m.soFar}</Text> : null}
        </>
      ) : null}
      {!m.enough && m.hidden ? <Text style={styles.basis}>{m.neededLabel}</Text> : null}
      {m.enough && !m.hidden ? (
        <View style={styles.stats}>
          <Stat value={m.words ?? '–'} label="French words" testID="french-words" />
          <Stat value={m.pace ?? '–'} label={m.paceLabel} testID="french-pace" />
        </View>
      ) : null}
      {m.basis ? <Text style={styles.basis}>{m.basis}</Text> : null}
      <View style={{ flex: 1 }} />
      {m.hidden ? (
        <View style={styles.band} testID="french-hidden">
          <Text style={styles.bandTitle}>{HIDDEN_LINE}</Text>
          <Text style={styles.bandText}>{HIDDEN_HELP}</Text>
        </View>
      ) : m.note ? (
        <View style={styles.band} testID="french-before-after">
          <Text style={styles.bandTitle}>Before and after</Text>
          <Text style={styles.bandText}>{m.note}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Stat({ value, label, testID }: { value: string; label: string; testID?: string }) {
  return (
    <View style={styles.stat} testID={testID}>
      <Text style={[styles.statNum, value === '–' && styles.statNone]}>{value}</Text>
      <Text style={styles.statLabel} numberOfLines={2}>{label}</Text>
    </View>
  );
}

/** One habit: its hue mark, name and examples, the comparison in words, then this week's rate and your usual. */
function HabitRow({ r, hidden }: { r: FrenchRow; hidden: boolean }) {
  const hue = habitHue(r.key);
  return (
    <View style={styles.row} testID={`french-${r.key}`}>
      <View style={[styles.mark, { backgroundColor: hue.hue }]} />
      <View style={styles.rowLabel}>
        <Text style={styles.habit} numberOfLines={1}>{r.name}</Text>
        <Text style={styles.examples} numberOfLines={2}>{r.examples}</Text>
      </View>
      <View style={styles.pillCol}>
        <Chip text={r.word} tone={r.tone} testID={`french-compare-${r.key}`} />
      </View>
      {hidden ? null : (
        <View style={styles.numCol}>
          {r.now && r.now !== '–' ? <Text style={styles.rate} numberOfLines={1}>{r.now}</Text> : null}
          <Text style={styles.usual} numberOfLines={1}>{`usual ${r.usual ?? '–'}`}</Text>
        </View>
      )}
    </View>
  );
}

function HowRow({ r }: { r: FrenchRow }) {
  return (
    <View style={styles.howRow} testID={`french-how-${r.key}`}>
      <View style={[styles.mark, styles.howMark, { backgroundColor: habitHue(r.key).hue }]} />
      <View style={styles.rowLabel}>
        <Text style={styles.habit} numberOfLines={1}>{r.name}</Text>
        <Text style={styles.howWords} numberOfLines={2}>{r.allExamples}</Text>
        {r.note ? <Text style={styles.howNote} numberOfLines={2}>{r.note}</Text> : null}
      </View>
    </View>
  );
}

const PAD = { paddingHorizontal: SP.xxl, paddingVertical: 44 };

const styles = StyleSheet.create({
  wrap: { flex: 1, flexDirection: 'row' },
  hero: { width: SPLIT.left, backgroundColor: C.paper, borderRadius: R.l, ...PAD, marginRight: SP.l, overflow: 'hidden' },
  heroKicker: { color: C.inkDim, fontSize: T.title, fontWeight: '600', fontFamily: F.family },
  headline: { color: C.ink, fontSize: T.h1, lineHeight: 72, fontWeight: '700', marginTop: SP.m, fontFamily: F.family },
  heroNum: { color: C.ink, fontSize: 220, lineHeight: 232, fontWeight: '700', marginTop: SP.xs, fontFamily: F.family },
  heroLabel: { color: C.ink, fontSize: T.h2, lineHeight: 56, fontWeight: '600', marginTop: -SP.s, fontFamily: F.family },
  soFar: { color: C.inkDim, fontSize: T.body, marginTop: SP.m, marginBottom: SP.l, fontFamily: F.family },
  stats: { flexDirection: 'row', marginTop: SP.xl },
  stat: { flex: 1, paddingRight: SP.l },
  statNum: { color: C.ink, fontSize: T.big, lineHeight: 128, fontWeight: '700', fontFamily: F.family },
  statNone: { color: C.inkFaint },
  statLabel: { color: C.ink, fontSize: T.body, fontWeight: '600', fontFamily: F.family },
  basis: { color: C.inkDim, fontSize: T.body, lineHeight: 40, marginTop: SP.l, marginBottom: SP.m, fontFamily: F.family },
  // the before/after note, or the hidden-numbers line: the foot of the paper card, under a hairline
  band: { borderTopWidth: 1, borderColor: 'rgba(27,22,15,0.16)', paddingTop: SP.m },
  bandTitle: { color: C.ink, fontSize: T.small, fontWeight: '700', fontFamily: F.family },
  bandText: { color: C.inkDim, fontSize: T.small, lineHeight: 36, marginTop: 4, fontFamily: F.family },
  side: { flex: 1 },
  card: { backgroundColor: C.surface, borderRadius: R.l, ...PAD },
  habits: { flex: 1, paddingVertical: SP.xl },
  cardHead: { marginBottom: SP.m },
  cardTitle: { flexShrink: 1, color: C.text, fontSize: T.title, fontWeight: '700', fontFamily: F.family },
  cardNote: { color: C.faint, fontSize: T.label, marginTop: 4, fontFamily: F.family },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: SP.s, borderTopWidth: 1, borderColor: C.rule },
  mark: { width: 8, height: 56, borderRadius: 4, marginRight: SP.m },
  rowLabel: { flex: 1, paddingRight: SP.s },
  habit: { color: C.text, fontSize: T.body, fontWeight: '600', fontFamily: F.family },
  examples: { color: C.faint, fontSize: T.label, marginTop: 2, fontFamily: F.family },
  // a fixed column, so every pill starts at the same edge
  pillCol: { width: 296, alignItems: 'flex-start', marginRight: SP.s },
  numCol: { width: 120, alignItems: 'flex-end' },
  // one ink for every rate: the pill alone carries lower or higher
  rate: { color: C.text, fontSize: 52, lineHeight: 60, fontWeight: '700', fontFamily: F.family },
  usual: { color: C.dim, fontSize: T.label, fontFamily: F.family },
  // the full lists differ in length, so these rows take their own height and line up at the top
  howRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: SP.m, borderTopWidth: 1, borderColor: C.rule },
  howMark: { height: 32, marginTop: 4 },
  howWords: { color: C.dim, fontSize: T.label, lineHeight: 32, marginTop: 4, fontFamily: F.family },
  howNote: { color: C.faint, fontSize: T.label, lineHeight: 32, marginTop: 2, fontFamily: F.family },
  // a small inset: the focused button grows a little and must not touch the clip edge
  foot: { flexDirection: 'row', alignItems: 'center', marginTop: SP.m, paddingLeft: SP.xs },
});
