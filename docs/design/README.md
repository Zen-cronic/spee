# Spee design system for iPhone and Apple Watch

The iPhone and Watch apps use the same design system as the phone page (`web/phone/src/style.css`) and the TV (`tv/web/src/theme.ts`): a warm espresso ground, a cream paper card for the one thing to do with a 6 pt lime top edge, 22 pt card corners, pill controls at least 44 pt tall, and the two-bubble mark.

## Colour meanings

Each colour has one meaning and is never decoration.

| Token | Hex | Meaning |
|---|---|---|
| lime | #d7f26a | The action and a pass ("Said it") |
| coral | #f2876e | "Not yet" |
| bee | #8ccfff | "Checked by Bee", nothing else |
| amber | #e9c46a | A lost connection, always with the words |
| paper | #f6eedd | The card with the one line to say |

## Tokens

`design/tokens.json` is the only source. The Swift file is generated from it:

```bash
node design/gen-tokens.mjs          # writes apple/Shared/Generated/SpeeTokens.swift
node design/gen-tokens.mjs --check  # fails when the Swift file is out of date
```

Never type a hex value into Swift. Add or change it in `tokens.json` and regenerate. A colour change starts as a comparison sheet of 2 to 4 options.

## Fonts

Every view takes its type from `SpeeFont` (`apple/Shared/SpeeFont.swift`): `display` for headings and the line to say, `text` for everything else. Three open-licence pairs are on the font sheet. Until one is picked (`font.picked` in `tokens.json`), the app uses the platform face as a placeholder.

To render an option in the simulator without bundling it:

```bash
./design/fetch-font-candidates.sh   # downloads into apple/FontCandidates (ignored by git)
SIMCTL_CHILD_SPEE_FONT_OPTION=a SIMCTL_CHILD_SPEE_FONT_DIR="$PWD/apple/FontCandidates" \
  xcrun simctl launch <simulator id> com.kaungzinhein.spee
```

After the pick, copy only that option's files into `apple/Shared/Fonts`, add them to both targets as resources, and set `font.picked`.

## Project

The Xcode project is generated with XcodeGen from `apple/project.yml` and is not checked in:

```bash
cd apple && xcodegen
xcodebuild -project Spee.xcodeproj -scheme Spee -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
```

Targets: `Spee` (iOS, `com.kaungzinhein.spee`) embeds `SpeeWatch` (watchOS, `com.kaungzinhein.spee.watchkitapp`).

## Today data

Today reads the hub's `GET /api/watch/today`, `{items:[{id, track:"en"|"fr", line, status}]}`, with `status` one of `todo`, `waiting`, `passed` or `not_yet`. Two optional fields make the screen clearer when the hub sends them: `note` (where the line fits in the day) and `meaning` (the English sense of a French line). One status field drives every status word, colour and pill, so they never disagree.
