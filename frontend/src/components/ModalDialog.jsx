import React, { useEffect, useRef } from 'react';

/**
 * Native <dialog> modal:
 * - Uses showModal() (top layer, inert page, focus containment, Esc dismissal, focus return)
 * - Uses closedby="any" (or "none" while locked) with pointerdown/pointerup bounds fallback
 */
export default function ModalDialog({
  open,
  onClose,
  titleId,
  className = '',
  dismissible = true,
  children
}) {
  const dialogRef = useRef(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers without <dialog closedby> support (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !dismissible || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    const onPointerDown = (e) => {
      pressedOutsideRef.current = isOutside(e);
    };
    const onPointerUp = (e) => {
      if (pressedOutsideRef.current && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutsideRef.current = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [dismissible]);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) dialog.returnValue = '';
    if (open && !dismissible) {
      if (dialog && !dialog.open) dialog.showModal();
      return;
    }
    onClose?.();
  };

  const handleCancel = (e) => {
    if (!dismissible) {
      e.preventDefault();
    }
  };

  const closedByProp = { closedby: dismissible ? 'any' : 'none' };

  return (
    <dialog
      ref={dialogRef}
      className={`modal-dialog ${className}`.trim()}
      aria-labelledby={titleId}
      onClose={handleClose}
      onCancel={handleCancel}
      {...closedByProp}
    >
      {open ? children : null}
    </dialog>
  );
}
