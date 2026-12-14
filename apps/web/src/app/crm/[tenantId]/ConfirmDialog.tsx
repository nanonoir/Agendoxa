"use client";

import {
  Button,
  Dialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";

export function ConfirmDialog({
  trigger,
  title,
  description,
  confirm,
  onConfirm,
  danger = false,
}: {
  trigger: string;
  title: string;
  description: string;
  confirm: string;
  onConfirm: () => void;
  danger?: boolean;
}) {
  return (
    <DialogTrigger>
      <Button className={danger ? "crm-button danger" : "crm-button"}>
        {trigger}
      </Button>
      <ModalOverlay className="crm-overlay crm-backdrop" isDismissable>
        <Modal className="crm-panel w-full max-w-md">
          <Dialog className="space-y-4">
            {({ close }) => (
              <>
                <Heading slot="title" className="text-xl font-semibold">
                  {title}
                </Heading>
                <p className="text-sm text-muted">{description}</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button slot="close" className="crm-button">
                    {danger ? "Cancelar" : "Seguir editando"}
                  </Button>
                  <Button
                    className="crm-button danger"
                    onPress={() => {
                      close();
                      onConfirm();
                    }}
                  >
                    {confirm}
                  </Button>
                </div>
              </>
            )}
          </Dialog>
        </Modal>
      </ModalOverlay>
    </DialogTrigger>
  );
}
