#!/usr/bin/env bash
# Pulls the source reels and photos this film uses from the Smart Stage PRO media bucket into assets/.
# They are not committed because this repository is public (client listings and agent-likeness reels).
# Needs read access to the bucket (a Claude cloud session on the smart-stage-pro environment has it).
set -euo pipefail
cd "$(dirname "$0")/.."
B="https://smart-stage-pro-media-938733852197-us-east-2-an.s3.us-east-2.amazonaws.com"
mkdir -p assets/video assets/img
get() { echo "→ $2"; curl -fsSL -o "$2" "$B/$1"; }
R=smart-stage-reel-drafts/agent-marketing
get "$R/amj-1795637060817-5sjibp/9x16_1795637173391.mp4" assets/video/lmi-lincoln.mp4            # Local Market Insider · Lincoln
get "$R/amj-1795906509169-4wewmq/9x16_1795906689667.mp4" assets/video/why-list-with-me.mp4        # Why List With Me · strategy
get "$R/amj-1795904411816-uvs0mi/9x16_1795904566895.mp4" assets/video/meet-your-agent-how.mp4     # Meet Your Agent · How I Work
get "smart-stage-reel-finals/reel-1792616392520-sisu2n/unbranded.mp4" assets/video/open-house-reel.mp4   # Listing reel · 123 Demo St
get "smart-stage-video-finals/szregsolo_201benttreect_101726_6604/video_9x16_unbranded_1792254983845.mp4" assets/video/pro-plus-201-bent-tree.mp4
get "listings/123-demo-st/originals/backyard-back-porch-03.jpg" assets/img/photo-porch.jpg
get "listings/123-demo-st/originals/kitchen-01.jpg" assets/img/photo-kitchen.jpg
get "listings/201-bent-tree-ct/originals/primary-suite-bedroom-01.jpg" assets/img/suite-original.jpg
get "listings/201-bent-tree-ct/finals/primary-suite-bedroom-01.jpg" assets/img/suite-staged.jpg
echo "Done."
