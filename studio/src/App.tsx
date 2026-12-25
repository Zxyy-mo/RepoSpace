import * as React from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { fetchSession, type SessionInfo } from "@/lib/api";
import { Brand } from "@/components/Brand";
import { Alert, Button, Card, CardContent, CardHeader } from "@/components/ui";
import { LoginView } from "@/pages/LoginView";
import { RelayDeploymentContext } from "@/components/WorkerRelayDeployGuide";

const StudioDashboard = React.lazy(() =>
  import("@/pages/WorkspaceDashboard").then((mod) => ({ default: mod.WorkspaceDashboard }))
);

function BootScreen({ label }: { label: string }) {
  return (
    <main className="studio-grid relative flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-6">
      <Brand />
      <div className="inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="size-4 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </main>
  );
}

export default function App() {
  const [session, setSession] = React.useState<SessionInfo | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const loadSession = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const info = await fetchSession();
      setSession(info);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "无法连接到本地 Studio 服务");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadSession();
  }, [loadSession]);

  if (loading) {
    return <BootScreen label="正在连接本地 RepoSpace Studio…" />;
  }

  if (loadError || !session) {
    return (
      <main className="studio-grid relative flex min-h-dvh items-center justify-center bg-background p-6">
        <Card className="relative w-full max-w-md">
          <CardHeader className="space-y-3">
            <Brand />
            <h1 className="text-base font-semibold tracking-tight text-foreground">无法连接到本地 Studio</h1>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert variant="destructive" role="alert">
              {loadError ?? "Studio 服务未响应，请确认终端中的 RepoSpace Studio 仍在运行。"}
            </Alert>
            <p className="text-xs leading-relaxed text-muted-foreground">
              如果服务尚未启动，可双击项目根目录的 <code className="font-mono text-foreground">start.cmd</code>（或运行{" "}
              <code className="font-mono text-foreground">npm run up</code>）重新拉起。
            </p>
            <Button variant="default" size="sm" onClick={() => void loadSession()} className="w-full">
              <RefreshCw className="size-3.5" aria-hidden="true" />
              重新连接
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  if (!session.authenticated) {
    return <LoginView studioPort={session.studioPort} onAuthenticated={() => void loadSession()} />;
  }

  return (
    <React.Suspense fallback={<BootScreen label="正在加载工作台…" />}>
      <RelayDeploymentContext.Provider value={session}>
        <StudioDashboard session={session} onSignedOut={() => void loadSession()} />
      </RelayDeploymentContext.Provider>
    </React.Suspense>
  );
}
