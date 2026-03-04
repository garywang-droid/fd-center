import React, { useState, useEffect, useMemo, useRef } from "react";
import { db, auth } from "./firebase.js";
import {
  collection, onSnapshot, doc, setDoc, updateDoc, deleteDoc, serverTimestamp
} from "firebase/firestore";
import { signInAnonymously, onAuthStateChanged } from "firebase/auth";

/* ─── 集合路径 ──────────────────────────────────────────── */
const CRM = "sinovalink-crm";
const OPS = "default-app-id";
const col = (aid, c) => `artifacts/${aid}/public/data/${c}`;
const listen = (aid, c, cb) =>
  onSnapshot(collection(db, col(aid, c)), s => cb(s.docs.map(d => ({ ...d.data(), _id: d.id }))), console.error);

/* ─── 阶段配置 ──────────────────────────────────────────── */
const PHASES = [
  { name: "签约启动",   max: 3   },
  { name: "市场定位",   max: 14  },
  { name: "在地化基建", max: 21  },
  { name: "市场渗透",   max: 60  },
  { name: "内部建设",   max: 30  },
  { name: "静默激活",   max: 45  },
  { name: "全景管理",   max: 999 },
];
const PH_NAMES = PHASES.map(p => p.name);
const phIdx = n => { const i = PH_NAMES.indexOf(n); return i < 0 ? 0 : i; };

/* ─── 设计令牌 ──────────────────────────────────────────── */
const T = {
  bg:        "#f0f4f9",
  glass:     "rgba(255,255,255,0.65)",
  glassDark: "rgba(255,255,255,0.85)",
  border:    "rgba(255,255,255,0.5)",
  borderMd:  "rgba(200,208,224,0.6)",
  text:      "#1a2035",
  sub:       "#4a5568",
  muted:     "#718096",
  accent:    "#2563eb",
  accentBg:  "rgba(37,99,235,0.08)",
  red:       "#dc2626",
  redBg:     "rgba(220,38,38,0.08)",
  orange:    "#ea580c",
  orangeBg:  "rgba(234,88,12,0.08)",
  green:     "#16a34a",
  greenBg:   "rgba(22,163,74,0.08)",
  yellow:    "#d97706",
  yellowBg:  "rgba(217,119,6,0.08)",
  purple:    "#7c3aed",
  purpleBg:  "rgba(124,58,237,0.08)",
  teal:      "#0d9488",
  tealBg:    "rgba(13,148,136,0.08)",
  slate:     "#64748b",
};

/* ─── 工具函数 ──────────────────────────────────────────── */
function isBombed(t) {
  return t.burningDeadline?.seconds && Date.now() > t.burningDeadline.seconds * 1000 && t.status !== "completed";
}
function isStuckTask(t) {
  if (t.status === "completed") return false;
  const ref = t.updatedAt || t.createdAt;
  if (!ref?.seconds) return false;
  return (Date.now() - ref.seconds * 1000) > 5 * 86400000;
}
function computeLag(client, tasks) {
  const startTs = client.startDate || client.createdAt;
  if (!startTs?.seconds) return { days: 0, phase: "—" };
  const pending = tasks.filter(t => t.status !== "completed");
  const curPhase = pending.sort((a, b) => phIdx(b.phase) - phIdx(a.phase))[0];
  if (!curPhase) return { days: 0, phase: "完成" };
  const ph = PHASES.find(p => p.name === curPhase.phase);
  const phaseTasks = tasks.filter(t => t.phase === curPhase.phase && t.status !== "completed");
  const oldest = phaseTasks.reduce((mn, t) => {
    const sec = t.createdAt?.seconds || Infinity;
    return sec < (mn.createdAt?.seconds || Infinity) ? t : mn;
  }, phaseTasks[0]);
  if (!oldest?.createdAt?.seconds) return { days: 0, phase: curPhase.phase };
  const phDays = Math.floor((Date.now() - oldest.createdAt.seconds * 1000) / 86400000);
  const over = Math.max(0, phDays - (ph?.max || 30));
  return { days: over, phase: curPhase.phase };
}
function computeHealth(client, tasks, crmStats) {
  const bombs   = tasks.filter(isBombed);
  const blocked = tasks.filter(t => t.status !== "completed" && isStuckTask(t));
  const lag     = computeLag(client, tasks);
  const { A = 0, S = 0, rate = "—" } = crmStats || {};
  const rateNum = rate === "—" ? null : parseFloat(rate);
  let summary = "", status = "healthy";
  if (bombs.length > 0) {
    status  = "critical";
    summary = `💣 ${bombs.length}个炸弹待处理，${bombs[0].role}负责的「${bombs[0].name}」已逾期`;
  } else if (lag.days > 14) {
    status  = "critical";
    summary = `🔴 当前阶段「${lag.phase}」已超期${lag.days}天，需立即推进`;
  } else if (blocked.length > 0) {
    status  = "warning";
    summary = `⚠️ 「${blocked[0].phase}」阶段有${blocked.length}个任务停滞超5天`;
  } else if (lag.days > 5) {
    status  = "warning";
    summary = `🟡 进度轻度落后${lag.days}天，关注「${lag.phase}」阶段`;
  } else if (!A && !S && rateNum !== null && rateNum < 10) {
    status  = "warning";
    summary = `📉 战役回关率仅${rateNum}%，建议复盘穿刺策略`;
  } else if ((A > 0 || S > 0) && rateNum !== null && rateNum >= 20) {
    status  = "healthy";
    summary = `✅ 进度正常，${A}个A级+${S}个S级线索追踪中，回关率${rate}%`;
  } else if (tasks.length === 0) {
    status  = "idle";
    summary = `⏸ 暂无任务数据，请检查指挥台是否已建立任务链`;
  } else {
    status  = "healthy";
    summary = `✅ 任务推进正常，当前阶段「${lag.phase}」`;
  }
  return { status, summary, bombs: bombs.length, blocked: blocked.length, lagDays: lag.days, lagPhase: lag.phase };
}
const fmtDate = ts => {
  if (!ts) return "—";
  const d = ts.seconds ? new Date(ts.seconds * 1000) : new Date(ts);
  return d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
};
const isoDate = ts => {
  if (!ts) return "";
  const d = ts.seconds ? new Date(ts.seconds * 1000) : new Date(ts);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

/* ─── 导出语料 ──────────────────────────────────────────── */
function generateExport(clients, tasks, leads, campaigns, fdNotes, fdTasks, lagMap, healthMap) {
  const now = new Date().toLocaleString("zh-CN");
  let txt = `# SINOVALINK FD 全局复盘语料\n生成时间：${now}\n\n`;
  txt += `## 📋 AI 分析指令\n你是一位资深B2B出海业务战略顾问。请阅读以下所有客户的完整作战状态，然后：\n1. 对每个客户给出一句话整体评价\n2. 识别哪些客户存在系统性风险或瓶颈\n3. 给出本周FD应重点介入的3个优先动作\n4. 如有战役数据，分析穿刺策略是否需要调整\n\n---\n\n`;
  clients.forEach(c => {
    const ct     = tasks.filter(t => t.clientId === c._id);
    const done   = ct.filter(t => t.status === "completed").length;
    const bombs  = ct.filter(isBombed);
    const stuck  = ct.filter(t => t.status !== "completed" && isStuckTask(t));
    const lag    = lagMap[c._id] || {};
    const h      = healthMap[c._id] || {};
    const note   = fdNotes[c._id] || "";
    const fdPend = fdTasks.filter(t => t.clientId === c._id && t.status !== "completed");
    const startTs = c.startDate || c.createdAt;
    const daysIn  = startTs?.seconds ? Math.floor((Date.now() - startTs.seconds * 1000) / 86400000) : "?";
    const name = c.name?.toLowerCase().split(" ")[0] || "";
    const cL = leads.filter(l => !l.isSilentArchived && (l.projectName?.toLowerCase().includes(name) || name.includes(l.projectName?.toLowerCase() || "___")));
    const cC = campaigns.filter(cp => cp.projectName?.toLowerCase().includes(name) || name.includes(cp.projectName?.toLowerCase() || "___"));
    let d = 0, reach = 0, cv = 0;
    cC.forEach(cp => (cp.rounds || []).forEach(r => Object.values(r.accountStats || {}).forEach(st => { d += st.allocated || 0; reach += st.reached || 0; cv += st.cCount || 0; })));
    const rate = d > 0 ? ((cv / d) * 100).toFixed(1) : "—";
    txt += `## 客户：${c.name}\n- **健康状态**：[${h.status?.toUpperCase()}] ${h.summary}\n- **签约天数**：第${daysIn}天 | 当前阶段：${lag.currentPhase || "—"}\n- **任务进度**：${done}/${ct.length} 已完成`;
    if (bombs.length) txt += ` | ⚠️ ${bombs.length}个炸弹（${bombs.map(b => `${b.role}:${b.name}`).join("、")}）`;
    if (stuck.length) txt += ` | 🔄 ${stuck.length}个停滞（${stuck.map(s => `${s.role}:${s.name}`).join("、")}）`;
    txt += "\n";
    if (lag.days > 0) txt += `- **进度落后**：约${lag.days}天\n`;
    txt += `\n### 任务链\n`;
    PH_NAMES.forEach(ph => {
      const pT = ct.filter(t => t.phase === ph);
      if (!pT.length) return;
      const phDone = pT.filter(t => t.status === "completed").length;
      const phB = pT.filter(isBombed);
      const phS = pT.filter(t => t.status !== "completed" && isStuckTask(t));
      txt += `- [${ph}] ${phDone}/${pT.length}`;
      if (phB.length) txt += ` 💣${phB.map(t => `${t.role}→${t.name}`).join(",")}`;
      if (phS.length) txt += ` 🔄${phS.map(t => `${t.role}→${t.name}`).join(",")}`;
      txt += "\n";
    });
    txt += `\n### 战役数据\n- D:${d} 触达:${reach} C:${cv} 回关率:${rate}${rate !== "—" ? "%" : ""}\n`;
    txt += `- B:${cL.filter(l => l.level === "B").length} A:${cL.filter(l => l.level === "A").length} S:${cL.filter(l => l.level === "S").length}\n`;
    if (note) txt += `\n### FD备注\n${note}\n`;
    if (fdPend.length) { txt += `\n### FD待办\n`; fdPend.forEach(t => { txt += `- ${t.name}${isBombed(t) ? " 💣" : ""}\n`; }); }
    txt += "\n---\n\n";
  });
  return txt;
}

/* ════════════════════════════════════════════════════════
   UI 组件库
════════════════════════════════════════════════════════ */
const StatusDot = ({ status }) => {
  const map = { critical: T.red, warning: T.orange, healthy: T.green, idle: T.muted };
  return <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: "50%", background: map[status] || T.muted, flexShrink: 0, boxShadow: `0 0 10px ${map[status] || T.muted}88`, transition: "background 0.4s ease" }} />;
};

const Chip = ({ label, color, bg, small }) => (
  <span style={{ display: "inline-flex", alignItems: "center", padding: small ? "2px 8px" : "4px 10px", borderRadius: 99, fontSize: small ? 10 : 11, fontWeight: 600, background: bg || color + "1a", color, border: `1px solid ${color}25`, backdropFilter: "blur(4px)", whiteSpace: "nowrap", lineHeight: 1.6 }}>{label}</span>
);

const PhaseDots = ({ currentPhase }) => {
  const ci = phIdx(currentPhase);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      {PHASES.map((ph, i) => (
        <div key={ph.name} title={ph.name} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div style={{ width: i === ci ? 16 : 6, height: 6, borderRadius: 99, flexShrink: 0, background: i < ci ? T.green : i === ci ? T.accent : T.borderMd, boxShadow: i === ci ? `0 0 8px ${T.accent}88` : "none", transition: "all 0.5s cubic-bezier(0.34,1.56,0.64,1)" }} />
          {i < PHASES.length - 1 && <div style={{ width: 4, height: 2, borderRadius: 2, background: i < ci ? T.green + "44" : T.borderMd }} />}
        </div>
      ))}
      <span style={{ fontSize: 10, fontWeight: 600, color: T.muted, marginLeft: 6, whiteSpace: "nowrap" }}>{currentPhase || "—"}</span>
    </div>
  );
};

const ProgBar = ({ pct, color = T.accent, h = 6 }) => (
  <div style={{ background: T.borderMd, borderRadius: 99, height: h, overflow: "hidden", width: "100%" }}>
    <div style={{ width: `${Math.min(100, Math.max(0, pct || 0))}%`, height: "100%", background: color, borderRadius: 99, transition: "width 1s cubic-bezier(0.34,1.56,0.64,1)" }} />
  </div>
);

const Btn = ({ onClick, children, variant = "default", size = "md", disabled, title, style: sx = {} }) => {
  const s = {
    default: { bg: T.glassDark, color: T.sub, border: "1px solid rgba(255,255,255,0.85)" },
    primary: { bg: T.accent, color: "#fff", border: `1px solid ${T.accent}` },
    ghost:   { bg: "transparent", color: T.muted, border: "1px solid transparent" },
    gold:    { bg: T.yellowBg, color: T.yellow, border: `1px solid ${T.yellow}40` },
  }[variant] || { bg: T.glassDark, color: T.sub, border: "1px solid rgba(255,255,255,0.85)" };
  const pad = size === "sm" ? "4px 10px" : size === "xs" ? "3px 8px" : "8px 16px";
  return (
    <button onClick={onClick} disabled={disabled} title={title} style={{ background: s.bg, color: s.color, border: s.border, backdropFilter: "blur(10px)", padding: pad, borderRadius: 10, fontSize: size === "sm" || size === "xs" ? 11 : 12, fontWeight: 600, cursor: disabled ? "default" : "pointer", fontFamily: "inherit", opacity: disabled ? 0.5 : 1, whiteSpace: "nowrap", lineHeight: 1.5, boxShadow: variant === "primary" ? `0 4px 12px ${T.accent}44` : "0 2px 6px rgba(0,0,0,0.03)", transition: "all 0.3s ease", ...sx }}>{children}</button>
  );
};

const Modal = ({ show, onClose, title, width = 460, children }) => {
  if (!show) return null;
  return (
    <div onMouseDown={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.2)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 2000, backdropFilter: "blur(8px)" }}>
      <div onMouseDown={e => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.88)", backdropFilter: "blur(24px)", border: "1px solid rgba(255,255,255,0.9)", borderRadius: 16, width, maxWidth: "95vw", maxHeight: "88vh", overflow: "hidden", display: "flex", flexDirection: "column", boxShadow: "0 32px 80px rgba(31,38,135,0.12)" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(255,255,255,0.5)", display: "flex", justifyContent: "space-between", alignItems: "center", background: "rgba(255,255,255,0.5)" }}>
          <span style={{ fontWeight: 800, color: T.text, fontSize: 15 }}>{title}</span>
          <button onClick={onClose} style={{ background: "none", border: "none", color: T.muted, cursor: "pointer", fontSize: 20, lineHeight: 1 }}>×</button>
        </div>
        <div style={{ overflowY: "auto", flex: 1 }}>{children}</div>
      </div>
    </div>
  );
};

const Field = ({ label, children }) => (
  <div><div style={{ fontSize: 11, fontWeight: 700, color: T.sub, marginBottom: 6 }}>{label}</div>{children}</div>
);

const inputBase = { width: "100%", padding: "10px 12px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.7)", background: "rgba(255,255,255,0.55)", color: T.text, fontSize: 12, outline: "none", fontFamily: "inherit", boxSizing: "border-box", transition: "border 0.3s" };
const TextInput = ({ value, onChange, placeholder, type = "text" }) => (
  <input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} style={inputBase} />
);
const TextArea = ({ value, onChange, placeholder, rows = 4 }) => (
  <textarea value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows} style={{ ...inputBase, resize: "vertical", lineHeight: 1.6 }} />
);

/* ─── 任务链展开面板 ────────────────────────────────────── */
function TaskChainPanel({ tasks, fdTasks, completeFd, deleteFd, open }) {
  const byPhase = {};
  tasks.forEach(t => { if (!byPhase[t.phase]) byPhase[t.phase] = []; byPhase[t.phase].push(t); });
  return (
    <div style={{ display: "grid", gridTemplateRows: open ? "1fr" : "0fr", opacity: open ? 1 : 0, transition: "grid-template-rows 0.55s cubic-bezier(0.34,1.56,0.64,1), opacity 0.4s ease" }}>
      <div style={{ overflow: "hidden" }}>
        <div style={{ paddingTop: 14, marginTop: 10, borderTop: `1px dashed ${T.borderMd}` }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: T.sub, letterSpacing: .8, textTransform: "uppercase", marginBottom: 14 }}>完整任务链追踪</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {PH_NAMES.filter(ph => byPhase[ph]).map(ph => {
              const list = byPhase[ph];
              const doneN = list.filter(t => t.status === "completed").length;
              return (
                <div key={ph}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: doneN === list.length ? T.green : T.accent, textTransform: "uppercase", letterSpacing: .6 }}>{ph}</span>
                    <div style={{ flex: 1, height: 1, background: T.borderMd }} />
                    <span style={{ fontSize: 10, color: T.muted, fontFamily: "monospace" }}>{doneN}/{list.length}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingLeft: 4 }}>
                    {list.sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0)).map(t => {
                      const done = t.status === "completed", bombed = isBombed(t), stuck = isStuckTask(t);
                      return (
                        <div key={t._id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 12px", borderRadius: 9, background: bombed ? T.redBg : stuck && !done ? T.orangeBg : done ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.7)", border: `1px solid ${bombed ? T.red + "30" : stuck && !done ? T.orange + "30" : done ? "transparent" : "rgba(255,255,255,0.7)"}`, transition: "all 0.3s" }}>
                          <div style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: done ? T.green : bombed ? T.red : stuck ? T.orange : T.muted, boxShadow: done ? `0 0 6px ${T.green}88` : bombed ? `0 0 6px ${T.red}88` : "none" }} />
                          <span style={{ fontSize: 13, flex: 1, fontWeight: 500, color: done ? T.muted : bombed ? T.red : stuck ? T.orange : T.text, textDecoration: done ? "line-through" : "none" }}>{t.name}</span>
                          <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 6, background: "rgba(255,255,255,0.6)", color: T.sub, fontFamily: "monospace", fontWeight: 600 }}>{t.role}</span>
                          {bombed && <Chip label="💣 炸弹" color={T.red} small />}
                          {stuck && !done && !bombed && <Chip label="停滞" color={T.orange} small />}
                          {done && t.completedAt && <span style={{ fontSize: 10, color: T.muted }}>{fmtDate(t.completedAt)}</span>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {fdTasks.length > 0 && (
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: T.yellow, textTransform: "uppercase", letterSpacing: .6 }}>FD 提醒任务</span>
                  <div style={{ flex: 1, height: 1, background: T.borderMd }} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingLeft: 4 }}>
                  {fdTasks.map(t => {
                    const bombed = isBombed(t), done = t.status === "completed";
                    const dl = t.burningDeadline?.seconds ? new Date(t.burningDeadline.seconds * 1000) : null;
                    const dLeft = dl ? Math.ceil((dl - Date.now()) / 86400000) : null;
                    return (
                      <div key={t._id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 12px", borderRadius: 9, background: bombed ? T.redBg : done ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.7)", border: `1px solid ${bombed ? T.red + "30" : done ? "transparent" : "rgba(255,255,255,0.7)"}`, opacity: done ? 0.6 : 1, transition: "all 0.3s" }}>
                        <button onClick={() => completeFd(t)} style={{ width: 18, height: 18, borderRadius: "50%", flexShrink: 0, border: `2px solid ${done ? T.green : bombed ? T.red : T.muted}`, background: done ? T.green + "33" : "rgba(255,255,255,0.8)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0, transition: "all 0.3s" }}>
                          {done && <span style={{ fontSize: 10, color: T.green }}>✓</span>}
                        </button>
                        <span style={{ fontSize: 13, flex: 1, fontWeight: 500, color: done ? T.muted : bombed ? T.red : T.text, textDecoration: done ? "line-through" : "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</span>
                        {dl && !done && <span style={{ fontSize: 11, fontWeight: 600, color: bombed ? T.red : dLeft <= 1 ? T.orange : T.muted, fontFamily: "monospace" }}>{bombed ? "💣已炸" : dLeft === 0 ? "今天" : dLeft < 0 ? `逾${Math.abs(dLeft)}天` : `${dLeft}天后`}</span>}
                        <button onClick={() => deleteFd(t)} style={{ background: "none", border: "none", color: T.muted, cursor: "pointer", fontSize: 16, lineHeight: 1, padding: "0 4px", opacity: 0.6 }}>×</button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── 客户卡片 ──────────────────────────────────────────── */
function ClientCard({ client, tasks, fdTasks, fdNote, crmStats, lagInfo, health, onNote, onTask, onDateEdit, completeFd, deleteFd }) {
  const [open, setOpen] = useState(false);
  const ct = tasks.filter(t => t.clientId === client._id);
  const done = ct.filter(t => t.status === "completed").length;
  const pct = ct.length ? Math.round((done / ct.length) * 100) : 0;
  const myFdT = fdTasks.filter(t => t.clientId === client._id);
  const pendFd = myFdT.filter(t => t.status !== "completed");
  const startTs = client.startDate || client.createdAt;
  const daysIn = startTs?.seconds ? Math.floor((Date.now() - startTs.seconds * 1000) / 86400000) : "?";
  const { B = 0, A = 0, S = 0, d = 0, reach = 0, cv = 0, rate = "—" } = crmStats || {};
  const glowColor = { critical: "rgba(220,38,38,0.12)", warning: "rgba(234,88,12,0.08)", healthy: "rgba(22,163,74,0.04)", idle: "rgba(0,0,0,0)" }[health.status] || "rgba(0,0,0,0)";

  return (
    <div className="glass-card" style={{ borderRadius: 16, overflow: "hidden", position: "relative" }}>
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, background: `radial-gradient(circle at top left, ${glowColor} 0%, transparent 55%)`, pointerEvents: "none", zIndex: 0 }} />
      <div style={{ padding: "20px 22px", position: "relative", zIndex: 1 }}>
        {/* 行1：名称 + 摘要 */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
          <div style={{ marginTop: 4 }}><StatusDot status={health.status} /></div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
              <span style={{ fontWeight: 900, fontSize: 16, color: T.text, letterSpacing: -.5 }}>{client.name}</span>
              <span style={{ fontSize: 11, fontWeight: 600, color: T.muted, background: "rgba(0,0,0,0.04)", padding: "2px 8px", borderRadius: 6 }}>第{daysIn}天</span>
              <button onClick={() => onDateEdit(client)} style={{ fontSize: 11, fontWeight: 600, color: T.accent, background: "none", border: "none", cursor: "pointer", padding: 0, fontFamily: "inherit" }}>
                {startTs ? fmtDate(startTs) + " ✎" : "设定签约日期"}
              </button>
              {health.bombs > 0  && <Chip label={`💣 ${health.bombs}个炸弹`} color={T.red}    bg={T.redBg} />}
              {health.lagDays > 0 && <Chip label={`落后${health.lagDays}天`} color={health.lagDays > 14 ? T.red : T.orange} bg={health.lagDays > 14 ? T.redBg : T.orangeBg} />}
              {pendFd.length > 0  && <Chip label={`📌${pendFd.length}待办`} color={T.yellow}  bg={T.yellowBg} />}
            </div>
            <div style={{ fontSize: 13, fontWeight: 500, color: { critical: T.red, warning: T.orange, healthy: T.sub, idle: T.muted }[health.status], lineHeight: 1.6 }}>{health.summary}</div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            <Btn size="sm" onClick={() => onNote(client)} title="写备注">📝</Btn>
            <Btn size="sm" variant="gold" onClick={() => onTask(client._id)} title="建任务">＋</Btn>
          </div>
        </div>

        {/* 行2：阶段轨道 + 进度 */}
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16, background: "rgba(255,255,255,0.45)", padding: "12px 16px", borderRadius: 12 }}>
          <div style={{ flex: 1 }}><PhaseDots currentPhase={lagInfo.currentPhase} /></div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0, width: 150 }}>
            <ProgBar pct={pct} color={pct > 70 ? T.green : pct > 40 ? T.accent : T.orange} h={6} />
            <span style={{ fontSize: 12, fontWeight: 700, color: T.muted, fontFamily: "monospace", width: 44, textAlign: "right", flexShrink: 0 }}>{done}/{ct.length}</span>
          </div>
        </div>

        {/* 行3：战役漏斗 + 线索矩阵 */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1px 1fr", gap: 16, paddingBottom: 14 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, color: T.muted, letterSpacing: 1, textTransform: "uppercase", marginBottom: 10 }}>战役漏斗 (OS)</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {[{ l: "D配额", v: d, c: T.slate }, { l: "触达", v: reach, c: T.accent }, { l: "回关C", v: cv, c: T.yellow }].map(s => (
                <div key={s.l} style={{ textAlign: "center", minWidth: 44 }}>
                  <div style={{ fontSize: 18, fontWeight: 900, color: s.c, fontFamily: "monospace", lineHeight: 1 }}>{s.v}</div>
                  <div style={{ fontSize: 10, fontWeight: 600, color: T.muted, marginTop: 4 }}>{s.l}</div>
                </div>
              ))}
              {d > 0 && (
                <div style={{ textAlign: "center", minWidth: 44 }}>
                  <div style={{ fontSize: 18, fontWeight: 900, color: T.teal, fontFamily: "monospace", lineHeight: 1 }}>{rate}%</div>
                  <div style={{ fontSize: 10, fontWeight: 600, color: T.muted, marginTop: 4 }}>回关率</div>
                </div>
              )}
            </div>
          </div>
          <div style={{ background: "linear-gradient(to bottom, transparent, rgba(0,0,0,0.06), transparent)" }} />
          <div style={{ paddingLeft: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: T.muted, letterSpacing: 1, textTransform: "uppercase", marginBottom: 10 }}>线索矩阵 (CRM)</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {[{ l: "B级", v: B, c: T.accent }, { l: "A级", v: A, c: T.purple }, { l: "S级", v: S, c: T.red }].map(s => (
                <div key={s.l} style={{ textAlign: "center", minWidth: 36 }}>
                  <div style={{ fontSize: 18, fontWeight: 900, color: s.c, fontFamily: "monospace", lineHeight: 1 }}>{s.v}</div>
                  <div style={{ fontSize: 10, fontWeight: 600, color: T.muted, marginTop: 4 }}>{s.l}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* FD备注 */}
        {fdNote && (
          <div style={{ fontSize: 12, fontWeight: 500, color: T.yellow, lineHeight: 1.6, marginBottom: 12, padding: "10px 14px", background: T.yellowBg, borderRadius: 10, border: `1px solid ${T.yellow}30` }}>
            📝 {fdNote}
          </div>
        )}

        {/* 任务链 */}
        <TaskChainPanel tasks={ct} fdTasks={myFdT} completeFd={completeFd} deleteFd={deleteFd} open={open} />

        {/* 展开按钮 */}
        <button onClick={() => setOpen(o => !o)} style={{ width: "100%", padding: "10px 0", marginTop: 8, background: "rgba(255,255,255,0.5)", border: "1px solid rgba(255,255,255,0.85)", borderRadius: 10, color: T.sub, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, backdropFilter: "blur(4px)" }}>
          <span style={{ display: "inline-block", transition: "transform 0.4s cubic-bezier(0.34,1.56,0.64,1)", transform: open ? "rotate(180deg)" : "rotate(0deg)" }}>▼</span>
          {open ? "收起任务链" : "展开完整任务链"}
        </button>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════
   MAIN APP
════════════════════════════════════════════════════════ */
export default function App() {
  const [ready,    setReady]    = useState(false);
  const [clients,  setClients]  = useState([]);
  const [tasks,    setTasks]    = useState([]);
  const [leads,    setLeads]    = useState([]);
  const [camps,    setCamps]    = useState([]);
  const [fdTasks,  setFdTasks]  = useState([]);
  const [fdNotes,  setFdNotes]  = useState({});
  const [lastSync, setLastSync] = useState(new Date());
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [filterStatus,  setFilterStatus]  = useState("ALL");
  const [noteModal,   setNoteModal]   = useState(null);
  const [taskModal,   setTaskModal]   = useState(null);
  const [dateModal,   setDateModal]   = useState(null);
  const [exportModal, setExportModal] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [taskDraft, setTaskDraft] = useState({ name: "", deadline: "", note: "" });
  const [dateDraft, setDateDraft] = useState("");
  const [exportTxt, setExportTxt] = useState("");
  const [copyText,  setCopyText]  = useState("📋 复制");
  const cursorRef = useRef(null);

  /* 认证 */
  useEffect(() => {
    signInAnonymously(auth).catch(console.error);
    return onAuthStateChanged(auth, u => { if (u) setReady(true); });
  }, []);

  /* 数据订阅 */
  useEffect(() => {
    if (!ready) return;
    const tick = () => setLastSync(new Date());
    const subs = [
      listen(OPS, "clients",   d => { setClients(d); tick(); }),
      listen(OPS, "tasks",     d => { setTasks(d);   tick(); }),
      listen(CRM, "leads",     d => { setLeads(d);   tick(); }),
      listen(CRM, "campaigns", d => { setCamps(d);   tick(); }),
      listen(CRM, "fd_tasks",  d => { setFdTasks(d); tick(); }),
      listen(CRM, "fd_notes",  d => { const m = {}; d.forEach(n => { m[n.clientId] = n.content; }); setFdNotes(m); tick(); }),
    ];
    return () => subs.forEach(u => u());
  }, [ready]);

  /* 魔法光标 */
  useEffect(() => {
    const cursor = cursorRef.current;
    if (!cursor || !ready) return;
    let mx = window.innerWidth / 2, my = window.innerHeight / 2, cx = mx, cy = my, hovering = false;
    const onMove = e => { mx = e.clientX; my = e.clientY; hovering = !!e.target.closest("button,a"); };
    window.addEventListener("mousemove", onMove);
    const loop = () => {
      cx += (mx - cx) * 0.18; cy += (my - cy) * 0.18;
      const size = hovering ? 44 : 22;
      cursor.style.transform = `translate(${cx - size / 2}px, ${cy - size / 2}px)`;
      cursor.style.width = `${size}px`; cursor.style.height = `${size}px`;
      cursor.style.borderColor = hovering ? "rgba(37,99,235,0.4)" : "rgba(37,99,235,0.2)";
      cursor.style.backgroundColor = hovering ? "rgba(37,99,235,0.07)" : "transparent";
      requestAnimationFrame(loop);
    };
    loop();
    return () => window.removeEventListener("mousemove", onMove);
  }, [ready]);

  /* 数据聚合 */
  const crmData = useMemo(() => {
    const map = {};
    clients.forEach(c => {
      const name = c.name?.toLowerCase().split(" ")[0] || "";
      const cL = leads.filter(l => !l.isSilentArchived && (l.projectName?.toLowerCase().includes(name) || name.includes(l.projectName?.toLowerCase() || "___")));
      const cC = camps.filter(cp => cp.projectName?.toLowerCase().includes(name) || name.includes(cp.projectName?.toLowerCase() || "___"));
      let d = 0, reach = 0, cv = 0;
      cC.forEach(cp => (cp.rounds || []).forEach(r => Object.values(r.accountStats || {}).forEach(st => { d += st.allocated || 0; reach += st.reached || 0; cv += st.cCount || 0; })));
      map[c._id] = { B: cL.filter(l => l.level === "B").length, A: cL.filter(l => l.level === "A").length, S: cL.filter(l => l.level === "S").length, d, reach, cv, rate: d > 0 ? ((cv / d) * 100).toFixed(1) : "—" };
    });
    return map;
  }, [clients, leads, camps]);

  const lagMap = useMemo(() => {
    const m = {};
    clients.forEach(c => {
      const ct = tasks.filter(t => t.clientId === c._id);
      const lag = computeLag(c, ct);
      const cur = ct.filter(t => t.status !== "completed").sort((a, b) => phIdx(b.phase) - phIdx(a.phase))[0];
      m[c._id] = { ...lag, currentPhase: cur?.phase || "完成" };
    });
    return m;
  }, [clients, tasks]);

  const healthMap = useMemo(() => {
    const m = {};
    clients.forEach(c => m[c._id] = computeHealth(c, tasks.filter(t => t.clientId === c._id), crmData[c._id]));
    return m;
  }, [clients, tasks, crmData]);

  const stats = useMemo(() => {
    const vals = Object.values(healthMap);
    return { total: clients.length, critical: vals.filter(h => h.status === "critical").length, warning: vals.filter(h => h.status === "warning").length, healthy: vals.filter(h => h.status === "healthy").length, bombs: tasks.filter(isBombed).length + fdTasks.filter(isBombed).length, S: leads.filter(l => l.level === "S" && !l.isSilentArchived).length, fdPend: fdTasks.filter(t => t.status !== "completed").length };
  }, [clients, tasks, fdTasks, leads, healthMap]);

  const displayClients = useMemo(() => {
    const lw = { critical: 3, warning: 2, healthy: 1, idle: 0 };
    return [...clients].filter(c => filterStatus === "ALL" || healthMap[c._id]?.status === filterStatus).sort((a, b) => {
      const ha = healthMap[a._id] || {}, hb = healthMap[b._id] || {};
      if ((lw[ha.status] || 0) !== (lw[hb.status] || 0)) return (lw[hb.status] || 0) - (lw[ha.status] || 0);
      return (hb.bombs || 0) - (ha.bombs || 0);
    });
  }, [clients, healthMap, filterStatus]);

  /* Firebase 写操作 */
  const saveNote = async () => {
    if (!noteModal) return;
    await setDoc(doc(db, col(CRM, "fd_notes"), noteModal._id), { clientId: noteModal._id, content: noteDraft, updatedAt: serverTimestamp() });
    setNoteModal(null);
  };
  const createFdTask = async () => {
    if (!taskDraft.name.trim()) return;
    const cObj = taskModal && taskModal !== "GLOBAL" ? clients.find(c => c._id === taskModal) : null;
    await setDoc(doc(db, col(CRM, "fd_tasks"), `fdtask-${Date.now()}`), { name: taskDraft.name, note: taskDraft.note, clientId: cObj?._id || "GLOBAL", clientName: cObj?.name || "全局", status: "pending", burningDeadline: taskDraft.deadline ? new Date(taskDraft.deadline) : null, createdAt: serverTimestamp(), createdBy: "FD" });
    setTaskModal(null); setTaskDraft({ name: "", deadline: "", note: "" });
  };
  const completeFd = async t => { await updateDoc(doc(db, col(CRM, "fd_tasks"), t._id), { status: t.status === "completed" ? "pending" : "completed", completedAt: t.status !== "completed" ? serverTimestamp() : null }); };
  const deleteFd   = async t => { await deleteDoc(doc(db, col(CRM, "fd_tasks"), t._id)); };
  const saveDate   = async () => { if (!dateModal || !dateDraft) return; await updateDoc(doc(db, col(OPS, "clients"), dateModal._id), { startDate: new Date(dateDraft) }); setDateModal(null); };
  const handleExport = () => { setExportTxt(generateExport(clients, tasks, leads, camps, fdNotes, fdTasks, lagMap, healthMap)); setExportModal(true); setCopyText("📋 复制"); };
  const handleCopy = () => { const el = document.createElement("textarea"); el.value = exportTxt; document.body.appendChild(el); el.select(); document.execCommand("copy"); document.body.removeChild(el); setCopyText("✅ 已复制"); };
  const downloadExport = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([exportTxt], { type: "text/plain;charset=utf-8" })); a.download = `FD复盘语料_${new Date().toISOString().slice(0, 10)}.txt`; a.click(); };

  if (!ready) return (
    <div style={{ minHeight: "100vh", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 16, fontFamily: "system-ui" }}>
      <div style={{ width: 40, height: 40, border: "3px solid rgba(37,99,235,0.15)", borderTop: `3px solid ${T.accent}`, borderRadius: "50%", animation: "spin 1s ease infinite" }} />
      <span style={{ color: T.sub, fontSize: 14, fontWeight: 600 }}>连接 Firebase 中...</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  );

  return (
    <div style={{ minHeight: "100vh", background: T.bg, fontFamily: "'SF Pro Text','PingFang SC','Helvetica Neue',system-ui,sans-serif", color: T.text, position: "relative", overflow: "hidden" }}>
      <style>{`
        * { box-sizing: border-box; }
        ::-webkit-scrollbar { width: 6px; } ::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.12); border-radius: 99px; }
        input::placeholder, textarea::placeholder { color: ${T.muted}; }
        .glass-card { background: rgba(255,255,255,0.65); backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px); border: 1px solid rgba(255,255,255,0.82); transition: transform 0.5s cubic-bezier(0.34,1.56,0.64,1), box-shadow 0.5s ease; }
        .glass-card:hover { transform: translateY(-3px); box-shadow: 0 20px 40px rgba(31,38,135,0.08); }
        button:hover:not(:disabled) { filter: brightness(1.04); }
        button:active:not(:disabled) { transform: scale(0.97); }
        @keyframes blobFloat { 0%,100% { transform: translate(0,0) scale(1); } 50% { transform: translate(4vw,-4vh) scale(1.06); } }
        .blob { position: fixed; filter: blur(90px); opacity: 0.6; pointer-events: none; z-index: 0; border-radius: 50%; animation: blobFloat 28s infinite ease-in-out; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        .card-anim { animation: fadeIn 0.5s cubic-bezier(0.34,1.56,0.64,1) backwards; }
      `}</style>

      {/* 背景光斑 */}
      <div className="blob" style={{ top: "-10%", left: "-10%", width: "50vw", height: "50vw", background: "rgba(37,99,235,0.13)" }} />
      <div className="blob" style={{ top: "40%", right: "-15%", width: "55vw", height: "55vw", background: "rgba(124,58,237,0.09)", animationDelay: "-9s" }} />
      <div className="blob" style={{ bottom: "-20%", left: "20%", width: "45vw", height: "45vw", background: "rgba(13,148,136,0.09)", animationDelay: "-18s" }} />

      {/* 魔法光标 */}
      <div ref={cursorRef} style={{ position: "fixed", top: 0, left: 0, pointerEvents: "none", zIndex: 9999, borderRadius: "50%", border: "2px solid rgba(37,99,235,0.2)", boxShadow: "0 0 12px rgba(37,99,235,0.1)", transition: "width 0.3s, height 0.3s, background-color 0.2s, border-color 0.2s", backdropFilter: "blur(2px)" }} />

      {/* 顶部导航 */}
      <div style={{ position: "sticky", top: 16, zIndex: 100, margin: "0 24px", background: "rgba(255,255,255,0.68)", backdropFilter: "blur(24px)", border: "1px solid rgba(255,255,255,0.92)", borderRadius: 16, padding: "12px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", boxShadow: "0 8px 32px rgba(31,38,135,0.05)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div style={{ width: 32, height: 32, borderRadius: 10, background: `linear-gradient(135deg, ${T.accent}, #60a5fa)`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, color: "#fff", fontWeight: 900, boxShadow: `0 4px 12px ${T.accent}44` }}>⚡</div>
          <div>
            <div style={{ fontWeight: 900, fontSize: 16, letterSpacing: -.5, color: T.text }}>FD 全局管控中心</div>
            <div style={{ fontSize: 11, fontWeight: 600, color: T.muted }}>SINOVALINK OS × 指挥台 · 实时双向读写</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          {[{ l: "紧急", v: stats.critical, c: T.red }, { l: "关注", v: stats.warning, c: T.orange }, { l: "正常", v: stats.healthy, c: T.green }, { l: "炸弹", v: stats.bombs, c: T.red }, { l: "S级", v: stats.S, c: T.purple }].map((s, i) => (
            <div key={i} style={{ textAlign: "center", padding: "6px 12px", borderRadius: 12, background: "rgba(255,255,255,0.65)", border: "1px solid rgba(255,255,255,0.9)" }}>
              <div style={{ fontSize: 18, fontWeight: 900, color: s.c, lineHeight: 1, fontFamily: "monospace" }}>{s.v}</div>
              <div style={{ fontSize: 10, color: T.sub, fontWeight: 700, marginTop: 3 }}>{s.l}</div>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Btn variant="gold" onClick={() => setSidePanelOpen(o => !o)}>
            📌 FD 看板 {stats.fdPend > 0 && <span style={{ background: T.red, color: "#fff", borderRadius: 99, padding: "0 6px", marginLeft: 4, fontSize: 10 }}>{stats.fdPend}</span>}
          </Btn>
          <Btn onClick={handleExport}>📤 导出复盘</Btn>
          <span style={{ fontSize: 11, fontWeight: 600, color: T.muted, display: "flex", alignItems: "center", gap: 6, background: "rgba(255,255,255,0.65)", padding: "6px 12px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.9)" }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: T.green, display: "inline-block", boxShadow: `0 0 8px ${T.green}` }} />
            {lastSync.toLocaleTimeString()}
          </span>
        </div>
      </div>

      {/* 主体 */}
      <div style={{ display: "flex", height: "calc(100vh - 100px)", marginTop: 8, position: "relative", zIndex: 10 }}>
        <div style={{ flex: 1, overflowY: "auto", padding: "16px 24px 40px" }}>
          {/* 过滤栏 */}
          <div style={{ display: "flex", gap: 6, marginBottom: 24, padding: "8px", background: "rgba(255,255,255,0.45)", borderRadius: 14, border: "1px solid rgba(255,255,255,0.7)", width: "fit-content", backdropFilter: "blur(12px)" }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: T.muted, paddingLeft: 8, marginRight: 4 }}>筛选：</span>
            {[{ id: "ALL", label: `全部 (${stats.total})` }, { id: "critical", label: `🔴 紧急 (${stats.critical})` }, { id: "warning", label: `🟡 关注 (${stats.warning})` }, { id: "healthy", label: `🟢 正常 (${stats.healthy})` }].map(f => (
              <button key={f.id} onClick={() => setFilterStatus(f.id)} style={{ padding: "8px 16px", borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", background: filterStatus === f.id ? T.accent : "transparent", color: filterStatus === f.id ? "#fff" : T.sub, border: `1px solid ${filterStatus === f.id ? T.accent : "transparent"}`, boxShadow: filterStatus === f.id ? `0 4px 12px ${T.accent}44` : "none", transition: "all 0.3s ease" }}>{f.label}</button>
            ))}
          </div>

          {/* 客户卡片网格 */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(460px,1fr))", gap: 20 }}>
            {displayClients.map((c, i) => (
              <div key={c._id} className="card-anim" style={{ animationDelay: `${i * 0.05}s` }}>
                <ClientCard client={c} tasks={tasks} fdTasks={fdTasks} fdNote={fdNotes[c._id]} crmStats={crmData[c._id]} lagInfo={lagMap[c._id] || {}} health={healthMap[c._id] || { status: "idle", summary: "加载中...", bombs: 0 }} onNote={cl => { setNoteModal(cl); setNoteDraft(fdNotes[cl._id] || ""); }} onTask={id => setTaskModal(id)} onDateEdit={cl => { setDateModal(cl); setDateDraft(isoDate(cl.startDate || cl.createdAt)); }} completeFd={completeFd} deleteFd={deleteFd} />
              </div>
            ))}
            {displayClients.length === 0 && (
              <div className="glass-card" style={{ gridColumn: "span 2", textAlign: "center", padding: 80, color: T.sub, fontSize: 15, fontWeight: 600, borderRadius: 16 }}>
                {clients.length === 0 ? "正在从 Firebase 加载客户数据..." : "当前筛选条件下无客户"}
              </div>
            )}
          </div>
        </div>

        {/* FD看板侧边栏 */}
        <div style={{ width: sidePanelOpen ? 360 : 0, opacity: sidePanelOpen ? 1 : 0, borderLeft: sidePanelOpen ? "1px solid rgba(255,255,255,0.65)" : "none", background: "rgba(255,255,255,0.52)", backdropFilter: "blur(24px)", overflowY: "auto", overflowX: "hidden", flexShrink: 0, transition: "all 0.55s cubic-bezier(0.34,1.56,0.64,1)" }}>
          <div style={{ padding: "24px 20px", minWidth: 360 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
              <span style={{ fontWeight: 800, fontSize: 15, color: T.text }}>📌 FD 调度看板</span>
              <button onClick={() => setSidePanelOpen(false)} style={{ background: "rgba(255,255,255,0.8)", border: "1px solid rgba(255,255,255,0.9)", color: T.muted, cursor: "pointer", fontSize: 16, width: 30, height: 30, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
            </div>
            <Btn variant="gold" onClick={() => setTaskModal("GLOBAL")} style={{ width: "100%", marginBottom: 20 }}>＋ 创建全局任务</Btn>
            {(() => {
              const pending = fdTasks.filter(t => t.status !== "completed").sort((a, b) => (a.burningDeadline?.seconds || 9e9) - (b.burningDeadline?.seconds || 9e9));
              const done = fdTasks.filter(t => t.status === "completed").slice(0, 15);
              const byClient = {};
              pending.forEach(t => { const k = t.clientName || "全局"; if (!byClient[k]) byClient[k] = []; byClient[k].push(t); });
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                  {Object.keys(byClient).length === 0 && <div style={{ textAlign: "center", padding: "36px 0", color: T.muted, fontSize: 13, fontWeight: 600, background: "rgba(255,255,255,0.4)", borderRadius: 12 }}>🎉 暂无待办</div>}
                  {Object.entries(byClient).map(([name, list]) => (
                    <div key={name}>
                      <div style={{ fontSize: 11, fontWeight: 800, color: T.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10, display: "flex", alignItems: "center", gap: 8 }}>{name}<div style={{ flex: 1, height: 1, background: T.borderMd }} /></div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {list.map(t => {
                          const bombed = isBombed(t);
                          const dl = t.burningDeadline?.seconds ? new Date(t.burningDeadline.seconds * 1000) : null;
                          const dLeft = dl ? Math.ceil((dl - Date.now()) / 86400000) : null;
                          return (
                            <div key={t._id} className="glass-card" style={{ padding: "10px 14px", borderRadius: 12, display: "flex", alignItems: "center", gap: 10, background: bombed ? T.redBg : undefined }}>
                              <button onClick={() => completeFd(t)} style={{ width: 18, height: 18, borderRadius: "50%", flexShrink: 0, border: `2px solid ${bombed ? T.red : T.borderMd}`, background: "rgba(255,255,255,0.85)", cursor: "pointer", transition: "all 0.3s" }} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, color: bombed ? T.red : T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</div>
                                {t.note && <div style={{ fontSize: 11, color: T.muted, marginTop: 2 }}>{t.note}</div>}
                              </div>
                              {dl && <span style={{ fontSize: 10, fontWeight: 700, color: bombed ? T.red : dLeft <= 1 ? T.orange : T.muted, fontFamily: "monospace", flexShrink: 0 }}>{bombed ? "💣" : dLeft === 0 ? "今天" : dLeft < 0 ? `逾${Math.abs(dLeft)}d` : `${dLeft}d`}</span>}
                              <button onClick={() => deleteFd(t)} style={{ background: "none", border: "none", color: T.muted, cursor: "pointer", fontSize: 16, opacity: 0.6 }}>×</button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {done.length > 0 && (
                    <div style={{ opacity: 0.65 }}>
                      <div style={{ fontSize: 11, fontWeight: 800, color: T.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10 }}>近期完成</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {done.map(t => (
                          <div key={t._id} style={{ padding: "8px 12px", borderRadius: 10, background: "rgba(255,255,255,0.35)", display: "flex", alignItems: "center", gap: 10 }}>
                            <button onClick={() => completeFd(t)} style={{ width: 16, height: 16, borderRadius: "50%", border: `2px solid ${T.green}`, background: T.green + "33", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><span style={{ fontSize: 9, color: T.green }}>✓</span></button>
                            <div style={{ fontSize: 12, color: T.muted, textDecoration: "line-through", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</div>
                            <button onClick={() => deleteFd(t)} style={{ background: "none", border: "none", color: T.muted, cursor: "pointer", fontSize: 14, opacity: 0.5 }}>×</button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* 模态群 */}
      <Modal show={!!noteModal} onClose={() => setNoteModal(null)} title={`📝 战略备注 · ${noteModal?.name}`}>
        <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <TextArea value={noteDraft} onChange={setNoteDraft} placeholder="记录卡点原因、特殊情况、下一步计划..." rows={6} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <Btn onClick={() => setNoteModal(null)}>取消</Btn>
            <Btn variant="primary" onClick={saveNote}>保存备注</Btn>
          </div>
        </div>
      </Modal>

      <Modal show={taskModal !== null} onClose={() => setTaskModal(null)} title="📌 部署 FD 调度任务">
        <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 18 }}>
          {taskModal && taskModal !== "GLOBAL" && (
            <div style={{ fontSize: 13, color: T.accent, padding: "10px 14px", background: T.accentBg, borderRadius: 10, fontWeight: 600 }}>
              关联客户：{clients.find(c => c._id === taskModal)?.name}
            </div>
          )}
          <Field label="任务名称"><TextInput value={taskDraft.name} onChange={v => setTaskDraft(d => ({ ...d, name: v }))} placeholder="例：提醒团队补充客户素材" /></Field>
          <Field label="截止时间（选填，到期自动炸弹 💣）"><TextInput type="datetime-local" value={taskDraft.deadline} onChange={v => setTaskDraft(d => ({ ...d, deadline: v }))} /></Field>
          <Field label="背景说明（选填）"><TextArea value={taskDraft.note} onChange={v => setTaskDraft(d => ({ ...d, note: v }))} placeholder="提供任务上下文..." rows={3} /></Field>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <Btn onClick={() => setTaskModal(null)}>取消</Btn>
            <Btn variant="gold" onClick={createFdTask} disabled={!taskDraft.name.trim()}>创建</Btn>
          </div>
        </div>
      </Modal>

      <Modal show={!!dateModal} onClose={() => setDateModal(null)} title={`✎ 修改签约日期 · ${dateModal?.name}`} width={380}>
        <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <TextInput type="date" value={dateDraft} onChange={setDateDraft} />
          <div style={{ fontSize: 12, color: T.sub, lineHeight: 1.6, padding: 12, background: "rgba(255,255,255,0.5)", borderRadius: 10 }}>⚠️ 修改后进度落后计算将以新日期为基准重算。</div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <Btn onClick={() => setDateModal(null)}>取消</Btn>
            <Btn variant="primary" onClick={saveDate} disabled={!dateDraft}>保存</Btn>
          </div>
        </div>
      </Modal>

      <Modal show={exportModal} onClose={() => setExportModal(false)} title="📤 FD 复盘语料导出" width={680}>
        <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ fontSize: 13, color: T.sub, lineHeight: 1.6, padding: "12px 16px", background: T.accentBg, borderRadius: 12 }}>
            已生成 <strong>{clients.length}</strong> 个客户的完整作战状态语料，内置AI分析指令，直接粘贴至 Claude/GPT 即可获得战略复盘建议。
          </div>
          <textarea value={exportTxt} readOnly rows={16} style={{ width: "100%", padding: "14px 16px", borderRadius: 12, border: "1px solid rgba(255,255,255,0.8)", background: "rgba(255,255,255,0.6)", color: T.text, fontSize: 12, fontFamily: "Menlo,Consolas,monospace", lineHeight: 1.6, resize: "vertical", outline: "none", boxSizing: "border-box" }} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <Btn onClick={() => setExportModal(false)}>关闭</Btn>
            <Btn variant="primary" onClick={handleCopy}>{copyText}</Btn>
            <Btn variant="gold" onClick={downloadExport}>⬇ 下载 TXT</Btn>
          </div>
        </div>
      </Modal>
    </div>
  );
}
