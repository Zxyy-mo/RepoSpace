import type { StudioProject } from "@/lib/api";
import { ProjectSetupComposer } from "./ProjectSetupComposer";
import { ModalDialog } from "./ui";

export function AddProjectWizardModal({
  open,
  initialProjectRoot = "",
  suggestedPort,
  nativePickerSupported,
  platform,
  trustedRelayBaseUrl,
  onClose,
  onCreated
}: {
  open: boolean;
  initialProjectRoot?: string;
  suggestedPort: number;
  nativePickerSupported: boolean;
  platform?: string;
  trustedRelayBaseUrl?: string;
  onClose: () => void;
  onCreated: (project: StudioProject, autoStarted: boolean) => void;
}) {
  if (!open) return null;

  return (
    <ProjectSetupComposer
      mode="modal"
      resetKey="modal"
      initialProjectRoot={initialProjectRoot}
      suggestedPort={suggestedPort}
      nativePickerSupported={nativePickerSupported}
      platform={platform}
      trustedRelayBaseUrl={trustedRelayBaseUrl}
      onCreated={(project, autoStarted) => {
        onCreated(project, autoStarted);
        onClose();
      }}
      renderModal={(body, footer, busy) => (
        <ModalDialog
          open
          onClose={onClose}
          preventDismiss={busy}
          maxWidthClass="max-w-[54rem]"
          title="新增授权项目"
          description="选择目录和接入方式，默认只读。"
          footer={footer}
        >
          {body}
        </ModalDialog>
      )}
    />
  );
}
