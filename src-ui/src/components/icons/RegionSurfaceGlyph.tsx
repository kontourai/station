import {
  AgentGlyph,
  BoardGlyph,
  DiffGlyph,
  FolderGlyph,
  GlobeGlyph,
  HomeGlyph,
  MessageGlyph,
  PhoneGlyph,
  PlugGlyph,
  SidebarGlyph,
  TerminalGlyph,
} from './Glyph';

const surfaceGlyphs = new Map([
  ['agent', AgentGlyph],
  ['board', BoardGlyph],
  ['chat', MessageGlyph],
  ['device', PhoneGlyph],
  ['diff', DiffGlyph],
  ['files', FolderGlyph],
  ['globe', GlobeGlyph],
  ['home', HomeGlyph],
  ['plugin', PlugGlyph],
  ['terminal', TerminalGlyph],
]);

export function RegionSurfaceGlyph({ icon }: { icon?: string }) {
  const Glyph = surfaceGlyphs.get(icon ?? '') ?? SidebarGlyph;
  return <Glyph />;
}
