import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";

export interface McpServerEntry { name: string; url: string }
export interface PromptSkillEntry { name: string; instructions: string }
export interface PluginsState { mcpServers: McpServerEntry[]; promptSkills: PromptSkillEntry[] }
export const PLUGINS_STORAGE_KEY = "larpable.plugins.v1";

export function parsePluginsState(value: string | null): PluginsState {
  if (!value) return { mcpServers: [], promptSkills: [] };
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") throw new Error("invalid");
    const state = parsed as Partial<PluginsState>;
    return {
      mcpServers: Array.isArray(state.mcpServers) ? state.mcpServers.filter((x): x is McpServerEntry => !!x && typeof x.name === "string" && typeof x.url === "string") : [],
      promptSkills: Array.isArray(state.promptSkills) ? state.promptSkills.filter((x): x is PromptSkillEntry => !!x && typeof x.name === "string" && typeof x.instructions === "string") : [],
    };
  } catch { return { mcpServers: [], promptSkills: [] }; }
}

/** Initial plugin registry UI. MCP entries record endpoints only; connecting/tool execution is not provided here. */
export function PluginsScreen(): ReactNode {
  const [state, setState] = useState<PluginsState>(() => parsePluginsState(window.localStorage.getItem(PLUGINS_STORAGE_KEY)));
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [skillName, setSkillName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState("");
  function save(next: PluginsState) { setState(next); window.localStorage.setItem(PLUGINS_STORAGE_KEY, JSON.stringify(next)); }
  function addServer(event: React.FormEvent) {
    event.preventDefault();
    let endpoint: URL;
    try { endpoint = new URL(url.trim()); } catch { setError("Enter a valid HTTP(S) endpoint URL."); return; }
    if (!["http:", "https:"].includes(endpoint.protocol)) { setError("MCP endpoints must use HTTP or HTTPS."); return; }
    if (!name.trim()) { setError("Enter a server name."); return; }
    save({ ...state, mcpServers: [...state.mcpServers, { name: name.trim(), url: endpoint.toString() }] });
    setName(""); setUrl(""); setError("");
  }
  function addSkill(event: React.FormEvent) {
    event.preventDefault();
    if (!skillName.trim() || !instructions.trim()) { setError("Enter a skill name and instructions."); return; }
    save({ ...state, promptSkills: [...state.promptSkills, { name: skillName.trim(), instructions: instructions.trim() }] });
    setSkillName(""); setInstructions(""); setError("");
  }
  return <main className="mx-auto w-full max-w-3xl space-y-6 overflow-auto p-4 sm:p-6" data-testid="plugins-screen">
    <header><h1 className="text-xl font-semibold">Plugins</h1><p className="text-muted-foreground mt-1 text-sm">Configure MCP endpoints and reusable prompt instructions for this browser.</p></header>
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">MCP servers</h2><p className="text-muted-foreground text-sm">Browser support is Streamable HTTP only. Remote servers must allow browser CORS. Adding an endpoint saves its address; it does not connect or run tools.</p>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={addServer}><label className="grid gap-1 text-sm">Server name<input className="rounded-md border bg-background px-3 py-2" value={name} onChange={e=>setName(e.target.value)} placeholder="My server" /></label><label className="grid gap-1 text-sm">Streamable HTTP URL<input className="rounded-md border bg-background px-3 py-2" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://example.com/mcp" /></label><button className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-primary px-3 text-primary-foreground sm:col-span-2" type="submit"><Plus size={16}/>Add MCP server</button></form>
      <ul className="divide-y">{state.mcpServers.map((server,index)=><li className="flex items-center justify-between gap-3 py-2 text-sm" key={`${server.url}-${index}`}><span className="min-w-0"><strong>{server.name}</strong><span className="text-muted-foreground block truncate">{server.url}</span></span><button aria-label={`Remove ${server.name}`} onClick={()=>save({...state,mcpServers:state.mcpServers.filter((_,i)=>i!==index)})}><Trash2 size={16}/></button></li>)}</ul>
    </section>
    <section className="space-y-3 rounded-lg border p-4"><h2 className="font-medium">Prompt skills</h2><p className="text-muted-foreground text-sm">User-provided text saved as reusable prompt/instructions only. This is not runtime executable skill support; review content before using it.</p>
      <form className="grid gap-3" onSubmit={addSkill}><label className="grid gap-1 text-sm">Skill name<input className="rounded-md border bg-background px-3 py-2" value={skillName} onChange={e=>setSkillName(e.target.value)} placeholder="Writing style" /></label><label className="grid gap-1 text-sm">Prompt instructions<textarea className="min-h-28 rounded-md border bg-background px-3 py-2" value={instructions} onChange={e=>setInstructions(e.target.value)} placeholder="Describe the instructions to reuse…" /></label><button className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-primary px-3 text-primary-foreground" type="submit"><Plus size={16}/>Add prompt skill</button></form>
      <ul className="divide-y">{state.promptSkills.map((skill,index)=><li key={`${skill.name}-${index}`} className="flex items-start justify-between gap-3 py-2 text-sm"><span><strong>{skill.name}</strong><span className="text-muted-foreground block whitespace-pre-wrap">{skill.instructions}</span></span><button aria-label={`Remove ${skill.name}`} onClick={()=>save({...state,promptSkills:state.promptSkills.filter((_,i)=>i!==index)})}><Trash2 size={16}/></button></li>)}</ul>
    </section>{error && <p role="alert" className="text-destructive text-sm">{error}</p>}
  </main>;
}
