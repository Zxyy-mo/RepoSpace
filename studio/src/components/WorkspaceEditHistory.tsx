import * as React from "react";
import {
  getWorkspaceEdit,
  listWorkspaceEdits,
  undoWorkspaceEdit,
  type WorkspaceChange,
  type WorkspaceChangeDetail
} from "@/lib/api";
import { ChevronDown, History, RefreshCw } from "lucide-react";
import { Alert, Badge, Button } from "./ui";

const operationLabel = { create: "新增", modify: "修改", delete: "删除" };
const changeStatus = { applied: "已保存", interrupted: "部分文件需处理", rolled_back: "已恢复" };

export function WorkspaceEditHistory({ projectId, directMode }: { projectId: string; directMode: boolean }) {
  const [hasPriorEdits, setHasPriorEdits] = React.useState(false);
  const [history, setHistory] = React.useState<WorkspaceChange[]>();
  const [detail, setDetail] = React.useState<WorkspaceChangeDetail>();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const [undoId, setUndoId] = React.useState<string>();
  const [confirmation, setConfirmation] = React.useState(false);

  // Keep old batches accessible after changing modes without showing an empty
  // direct-edit control in every read-only and agent project.
  React.useEffect(() => {
    if (directMode) return;
    let current = true;
    void listWorkspaceEdits(projectId).then(
      result => { if (current) setHasPriorEdits(result.history.length > 0); },
      () => { if (current) setHasPriorEdits(true); }
    );
    return () => { current = false; };
  }, [directMode, projectId]);

  if (!directMode && !hasPriorEdits) return null;

  async function perform(action: () => Promise<void>) {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "无法读取变更记录");
    } finally {
      setPending(false);
    }
  }

  async function refresh() {
    setHistory((await listWorkspaceEdits(projectId)).history);
  }

  return (
    <div className="mt-4 space-y-3 border-t border-border pt-4">
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={pending}
        disabled={pending}
        onClick={() => void perform(refresh)}
      >
        {!pending &&
          (history ? (
            <RefreshCw aria-hidden="true" className="size-3.5" />
          ) : (
            <History aria-hidden="true" className="size-3.5" />
          ))}
        {history ? "刷新直改记录" : directMode ? "查看直改记录" : "查看以往的直改记录"}
      </Button>
      {history && (
        <p className="text-xs text-muted-foreground">仅记录通过工作区直改工具写入的变更。本地 Agent 和手动编辑的改动请在版本控制中检查。</p>
      )}
      {error && (
        <Alert role="alert" variant="destructive">
          {error}
        </Alert>
      )}
      {history?.length === 0 && (
        <p role="status" className="rounded-lg border border-border/70 bg-secondary/40 px-3.5 py-2.5 text-xs text-muted-foreground">
          暂无工作区直改记录。
        </p>
      )}
      {history && history.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-secondary/15">
          {history.map((change) => (
            <li key={change.changeId}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={detail?.change.changeId === change.changeId}
                className="h-auto w-full flex-wrap justify-start rounded-none py-2.5 text-left whitespace-normal aria-pressed:bg-selected"
                disabled={pending}
                onClick={() =>
                  void perform(async () => {
                    setDetail(await getWorkspaceEdit(projectId, change.changeId));
                    setUndoId(undefined);
                    setConfirmation(false);
                  })
                }
              >
                <span className="font-mono text-xs tabular-nums">
                  {new Date(change.createdAt * 1000).toLocaleString()}
                </span>
                <span className="text-xs text-muted-foreground">{change.changes.length} 个文件</span>
                <Badge variant={change.status === "interrupted" ? "warning" : "secondary"} className="ml-auto">
                  {changeStatus[change.status]}
                </Badge>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {detail && (
        <div className="space-y-3 rounded-xl border border-border bg-secondary/20 p-3.5">
          {detail.change.conflicts?.map((relative) => (
            <p key={relative} className="break-all text-xs text-status-warning">
              需要检查 {relative}
            </p>
          ))}
          {detail.files.map((file, index) => (
            <details key={file.path} className="studio-disclosure">
              <summary className="flex items-center gap-2 py-1 text-sm">
                <ChevronDown className="disclosure-chevron size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <Badge>{operationLabel[detail.change.changes[index].action]}</Badge>
                <code className="break-all font-mono text-xs">{file.path}</code>
              </summary>
              <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
                {(["before", "after"] as const).map((side) => (
                  <div key={side} className="min-w-0">
                    <p className="text-xs text-muted-foreground">
                      {side === "before" ? "修改前" : "修改后"}
                      {file[`${side}Truncated`] ? "（节选）" : ""}
                    </p>
                    <pre className="code-surface mt-1 max-h-48 overflow-auto rounded-md border p-3 font-mono text-xs leading-5">
                      {file[side] ?? "—"}
                    </pre>
                  </div>
                ))}
              </div>
            </details>
          ))}
          {detail.change.status === "applied" &&
            detail.change.changes.length > 0 &&
            (confirmation ? (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  loading={pending}
                  disabled={pending}
                  onClick={() =>
                    void perform(async () => {
                      const id = undoId ?? crypto.randomUUID();
                      setUndoId(id);
                      await undoWorkspaceEdit(projectId, detail.change.changeId, id);
                      setDetail(undefined);
                      setConfirmation(false);
                      await refresh();
                    })
                  }
                >
                  确认撤销
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => setConfirmation(false)}
                >
                  取消
                </Button>
              </div>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirmation(true)}>
                撤销这批变更
              </Button>
            ))}
        </div>
      )}
    </div>
  );
}
