export type WizardStep =
  | 'awaiting_name'
  | 'awaiting_rtsp'
  | 'awaiting_onvif_choice'
  | 'awaiting_onvif_port'
  | 'awaiting_onvif_user'
  | 'awaiting_onvif_pass';

export interface AddCameraDraft {
  step: WizardStep;
  name?: string;
  rtspUrl?: string;
  onvifEnabled?: boolean;
  onvifHost?: string;
  onvifPort?: number;
  onvifUsername?: string;
}

export class WizardManager {
  private readonly drafts = new Map<number, AddCameraDraft>();

  start(userId: number): AddCameraDraft {
    const draft: AddCameraDraft = { step: 'awaiting_name' };
    this.drafts.set(userId, draft);
    return draft;
  }

  get(userId: number): AddCameraDraft | undefined {
    return this.drafts.get(userId);
  }

  clear(userId: number): boolean {
    return this.drafts.delete(userId);
  }
}
