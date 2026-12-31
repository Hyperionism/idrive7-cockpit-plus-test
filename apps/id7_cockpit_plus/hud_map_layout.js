// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Shared by the renderer and the menu. Never use live lead/route data to size the map.
function hudMapLayout(s) {
    const first = (s.hudLine1 || 'off') !== 'off';
    const second = (s.hudLine2 || 'off') !== 'off';
    const third = (s.hudLine3 || 'off') !== 'off';
    const vitals = s.hudShowVitals !== false && (first || second || third);
    const headway = (s.hudHeadway || 'full') !== 'off';
    const compat = vitals || headway;
    const compactNav = compat && s.hudMapLayout === 'vitals_first';
    const aboveMap = s.hudMapNavOverlay !== false && !compactNav;
    // Leave the third row full width for braking / alerts. A single line + alert fits in 44px.
    const tallHeader = aboveMap && vitals && (third || (first && second));
    return { vitals, headway, compat, compactNav, aboveMap, tallHeader };
}

module.exports = hudMapLayout;
