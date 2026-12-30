export default `/* Keep the host theme, density and direction. Only the new surfaces are styled. */
.dc-nav,.dc-settings,.dc-modal {
  --dc-fg:var(--dsw-alias-label-primary, #22252a);
  --dc-muted:var(--dsw-alias-label-secondary,#737780);
  --dc-bg:var(--dsw-alias-bg-base,#fff);
  --dc-hover:var(--dsw-alias-interactive-bg-hover,rgba(120,130,148,.12));
  --dc-line:color-mix(in srgb,var(--dc-fg) 14%,transparent);
  --dc-accent:var(--dsw-alias-label-primary-bluish,#4265dd);
  color:var(--dc-fg);
  font:inherit;
  box-sizing:border-box;
  -webkit-app-region:no-drag;
}
.dc-nav *,.dc-settings * {box-sizing:border-box}
:is(.dc-nav,.dc-settings) button:where(:not([role=switch])) {
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;
  padding:0;margin:0;line-height:1.4;border-radius:8px;transition:background-color .12s;
}
:is(.dc-nav,.dc-settings) button:disabled{cursor:default;opacity:.52}
:is(.dc-nav,.dc-settings) button:focus-visible{outline:2px solid var(--dc-accent);outline-offset:1px}
:is(.dc-nav,.dc-settings) button:hover:not(:disabled):not([role=switch]):not(.dc-solid):not(.dc-chat-open){background:var(--dc-hover)}
:is(.dc-nav,.dc-settings) .dc-icon{width:30px;height:30px;flex-shrink:0;color:var(--dc-muted)}
.dc-field,.dc-form-foot,.dc-nav-head,.dc-chat-item{display:flex;align-items:center;gap:8px}
.dc-error,.dc-good{font-size:12px;overflow-wrap:anywhere}
.dc-settings .dc-solid{background:var(--dc-fg);color:var(--dc-bg);font-weight:500}
.dc-solid:not(:disabled):hover{filter:brightness(1.18)}
.dc-error{color:var(--dsw-alias-state-error,#c1473a)}
.dc-good{color:var(--dsw-alias-state-success,#278566)}
.dc-leaves{display:flex;gap:6px;flex-wrap:wrap}
.dc-leaves>span{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;
  border:1px solid var(--dc-line);border-radius:9px}
.dc-spin{display:inline-block;flex:none;width:13px;height:13px;border:1.8px solid currentColor;
  border-right-color:transparent;border-radius:50%;animation:dcu-chats-turn .85s linear infinite}
@keyframes dcu-chats-turn{to{transform:rotate(360deg)}}
.dc-modal{padding:0;width:min(92vw,540px);max-height:90vh;background:var(--dc-bg);border:1px solid var(--dc-line);
  border-radius:18px;box-shadow:0 12px 64px rgba(15,22,46,.16);margin:auto}
.dc-modal::backdrop{background:rgba(23,33,57,.22);backdrop-filter:blur(2px)}
.dc-settings {font-size:14px;line-height:1.45;min-width:0}
.dc-modal .dc-settings{margin:0;padding:22px;border:0;box-shadow:none;background:var(--dc-bg)}
.dc-settings .dcu-section-header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.dc-modal h3{margin:0;font-weight:600;font-size:17px}
.dc-settings .dcu-section-desc{margin:4px 0 0;color:var(--dc-muted);font-size:13px;line-height:1.6}
.dc-form{display:flex;flex-direction:column;min-width:0;margin-top:15px;gap:11px}
.dc-label,.dc-row .dcu-settings-row-label{display:flex;flex-direction:column;gap:5px;min-width:0;line-height:1.45;font-size:13px}
.dc-row .dcu-settings-row-hint{font-size:12px;color:var(--dc-muted)}
.dc-row.dcu-settings-row{display:flex;align-items:center;justify-content:space-between;gap:15px;min-height:unset;padding:6px 0}
.dc-field input,.dc-label textarea{min-width:0;flex:1;font:inherit;font-size:13px;line-height:1.55;
  color:var(--dc-fg);background:transparent;border:1px solid var(--dc-line);border-radius:8px;
  padding:7px 10px;outline:0;resize:vertical}
.dc-field input:focus,.dc-label textarea:focus{border-color:var(--dc-accent)}
.dc-label textarea{flex:none;min-height:62px}
.dc-settings .dc-btn{white-space:nowrap;font-size:13px;padding:7px 13px;border:1px solid var(--dc-line);min-height:34px}
.dc-example{overflow-wrap:anywhere;padding:11px 14px;border-radius:10px;background:var(--dc-hover);
  display:flex;flex-direction:column;gap:6px;color:var(--dc-muted);font-size:12px}
.dc-example code{font:inherit;font-size:13px;color:var(--dc-fg)}
.dc-leaves{padding:2px 0 0}
.dc-leaves>span{padding:3px 7px;font-size:12px}
.dc-form-foot{justify-content:space-between;gap:12px}
[data-dcu-chat-hidden],[data-dcu-projects-folded]{display:none!important}
[data-sidebar-workspace-header] .dc-project-control + [class*=\"sectionLabel\"],
[data-sidebar-workspace-header] .dc-project-control:has(+ [class*=\"sectionLabelHidden\"]){display:none!important}
.dc-project-control{display:flex;flex-shrink:0;align-items:center}
.dc-nav{padding:5px 2px 10px;pointer-events:auto;min-width:0;flex-shrink:0;font-size:14px}
.dc-nav-head{height:32px;color:var(--dsw-alias-label-tertiary,var(--dc-muted));justify-content:space-between}
.dc-nav-head .dc-collapse,[data-sidebar-workspace-header] .dc-project-toggle{
  display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:14px;font-weight:500;
  cursor:pointer;line-height:20px;background:transparent;color:inherit;border:none;padding:4px 9px}
[data-sidebar-workspace-header] .dc-project-toggle{padding:4px 0;vertical-align:middle}
[data-sidebar-workspace-header] .dc-project-toggle:hover{color:var(--dsw-alias-label-primary)}
.dc-nav-head .dc-collapse{margin-inline-end:auto}
.dc-nav-head .dc-icon{width:25px;height:25px}
.dc-chat-item{min-height:32px;border-radius:8px;gap:0;position:relative;min-width:0}
.dc-chat-item:hover,.dc-chat-item:focus-within,.dc-chat-item[data-selected]{background:var(--dc-hover)}
.dc-chat-item[data-selected]{background:color-mix(in srgb,var(--dc-fg) 9%,transparent)}
.dc-chat-item .dc-chat-open{min-width:0;padding:6px 9px;flex:1;align-self:stretch;justify-content:flex-start;text-align:left}
.dc-chat-open span:last-child{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;line-height:20px}
.dc-chat-actions{display:flex;width:0;overflow:hidden;margin-right:0}
.dc-chat-actions .dc-icon{width:23px;height:23px}
.dc-chat-item:is(:hover,:focus-within) .dc-chat-actions{width:46px;margin-right:4px}
.dc-nav .dc-empty{padding:6px 10px;font-size:13px;color:var(--dc-muted)}
@media(max-width:600px){
  .dc-modal .dc-settings{padding:15px}
}
@media(prefers-reduced-motion:reduce){.dc-spin{animation:none}}
`
