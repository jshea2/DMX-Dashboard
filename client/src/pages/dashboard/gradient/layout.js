const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

// The fixed Gradient layout: every look and every light the dashboard lists, in saved order, each
// once. Hidden sections and hidden items stay hidden. How Classic arranges them (which section,
// toggle / slider / radio) is ignored. Looks owned by another dashboard and lights without a
// profile are left out.
export function selectLayoutItems(layout, config) {
  const sections = (layout?.sections || []).filter((s) => s && s.visible !== false).slice().sort(byOrder);
  const profileIds = new Set((config?.fixtureProfiles || []).map((p) => p?.id).filter(Boolean));
  const looks = [];
  const fixtures = [];
  const seen = new Set();
  sections.forEach((section) => {
    (section.items || []).filter((i) => i && i.visible !== false).slice().sort(byOrder).forEach((item) => {
      const key = `${item.type}:${item.id}`;
      if (seen.has(key)) return;
      if (item.type === 'look') {
        const look = (config?.looks || []).find((l) => l && l.id === item.id && (!l.dashboardId || l.dashboardId === layout.id));
        if (look) { seen.add(key); looks.push(look); }
      } else if (item.type === 'fixture') {
        const fixture = (config?.fixtures || []).find((f) => f && f.id === item.id);
        if (fixture && profileIds.has(fixture.profileId)) { seen.add(key); fixtures.push(fixture); }
      }
    });
  });
  return {
    looks,
    fixtures,
    hasCueSection: sections.some((s) => s.type === 'static' && s.staticType === 'cues')
  };
}
