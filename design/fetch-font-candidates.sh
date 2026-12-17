#!/usr/bin/env bash
# Download the font options on the font sheet (all SIL Open Font License 1.1, from Google Fonts)
# into apple/FontCandidates/<option>/, which git ignores. Only the picked option is later
# copied into apple/Shared/Fonts and bundled.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/apple/FontCandidates"

fetch() { # option file css2-family-spec
  local opt="$1" file="$2" spec="$3"
  mkdir -p "$dest/$opt"
  local url
  url="$(curl -fsS "https://fonts.googleapis.com/css2?family=$spec" | grep -oE 'https://fonts.gstatic.com/[^)]+\.ttf' | head -1)"
  [ -n "$url" ] || { echo "no TTF for $spec" >&2; exit 1; }
  curl -fsS -o "$dest/$opt/$file" "$url"
  echo "$opt/$file"
}

fetch a RadioCanadaBig-Bold.ttf "Radio+Canada+Big:wght@700"
fetch a InclusiveSans-Regular.ttf "Inclusive+Sans:wght@400"
fetch a InclusiveSans-Bold.ttf "Inclusive+Sans:wght@700"
fetch b Anybody-ExpandedExtraBold.ttf "Anybody:wdth,wght@125,800"
fetch b Lexend-Regular.ttf "Lexend:wght@400"
fetch b Lexend-SemiBold.ttf "Lexend:wght@600"
fetch c BigShouldersDisplay-ExtraBold.ttf "Big+Shoulders+Display:wght@800"
fetch c AtkinsonHyperlegibleNext-Regular.ttf "Atkinson+Hyperlegible+Next:wght@400"
fetch c AtkinsonHyperlegibleNext-Bold.ttf "Atkinson+Hyperlegible+Next:wght@700"
