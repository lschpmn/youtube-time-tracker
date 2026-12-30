import { throttle } from 'lodash';
import { io, Socket } from 'socket.io-client';
import { host } from './endpoints';
import { MediaPlayer } from './types';
import { getPlayer, getRemainingTime, getVideoId, log, showPlayerControls } from './utils';

class VideoTimeManagement {
  private readonly isMobile: boolean;
  private disconnectTimeout: NodeJS.Timeout | null;
  private heartbeatPromise: Promise<void> | null = null;
  private lastTime: number = -1;
  private player: MediaPlayer;
  private ready: boolean = false;
  private socket: Socket;
  private videoId: string | null = null;
  private videoDuration: number | null = null;
  private _didInteract: boolean = false;
  private _timeReady: boolean = false;

  constructor() {
    document.addEventListener('keydown', ({ key }) => {
      if (key === ' ') this._didInteract = true;
    });

    this.isMobile = window.location.href.includes('m.youtube');
  }

  heartbeat() {
    if (!this.heartbeatPromise) {
      log('start heartbeat');

      this.heartbeatPromise = this.repeatingCall()
        .finally(() => {
          log('heartbeat done, resting');

          setTimeout(() => {
            this.heartbeatPromise = null;
            this.heartbeat();
          }, 1000);
        });
    }
  }

  private async repeatingCall() {
    log('repeatingCall');
    const player = getPlayer();
    const videoId = getVideoId();

    if (!videoId) return;

    if (videoId !== this.videoId) {
      this.videoId = videoId;
      this.reset();
    }

    if (player !== this.player) {
      this.setupAttachments();
    }

    if (!this.ready) await this.firstCall();
    else await this.regularCall();

    this.writePercentToTitle();
  }

  private setupAttachments() {
    log('attachToVideo');
    const player = getPlayer();
    if (!player) return;
    if (player === this.player) return;

    this.player = player;

    this.player.addEventListener('onStateChange', (state: number) => {
      const currentTime = this.player.getCurrentTime();
      const isPlaying = state === 1 || state === 3;
      log(`onStateChange, state: ${state}, time: ${currentTime}`);
      showPlayerControls(state !== 1);

      if (this.ready) {
        return;
      }

      if ([1, 2, 3].includes(state)) {
        this._timeReady = Math.abs(currentTime - this.lastTime) < 0.1 ||
          // sadly needed, as there's videos that wouldn't be able to play otherwise
          // and I don't want to dump the db to fix it
          this.videoDuration - this.lastTime < 5;
      }

      if (!this.videoDuration) this.videoDuration = this.player.getDuration();

      if (this._timeReady && this._didInteract && this.videoDuration) {
        this.ready = true;
        this.player.unMute();
      }

      if (!this.ready && isPlaying) this.player.pauseVideo();
    });

    // SOCKET.IO

    this.socket = io(host);

    this.socket.on('connect', () => {
      log('socket connected');
      if (this.disconnectTimeout) {
        clearTimeout(this.disconnectTimeout);
        this.disconnectTimeout = null;
      }
    });

    this.socket.on('disconnect', () => {
      this.disconnectTimeout = setTimeout(() => {
        log('socket disconnected');
        this.reset();
      }, 5000);
    });

    this.socket.on('time-update', (id: string, time: number) => this.incomingUpdate(id, time));

    document.querySelectorAll('.ytp-chrome-controls').forEach((el) => {
      // @ts-ignore
      el.style.opacity = '1';
    });
  }

  private async firstCall() {
    log('firstCall');
    if (!this.isMobile) this.player.pauseVideo();
    this.player.mute();
    this.player.onclick = () => this._didInteract = true;

    // TODO: grab video object and check both time and duration
    // TODO:    if either are empty, set the time and duration

    if (this.lastTime === -1) {
      const time = await this.socket.emitWithAck('get', this.videoId);
      const duration = this.player.getDuration();

      if (duration) {
        this.videoDuration = duration;
        this.lastTime = time || 0.01;

        this.socket.emit('set', this.videoId, this.lastTime, duration);
      }
    }

    const seekTime = Math.min(
      Math.max(this.lastTime, 0.01),
      this.videoDuration - 5,
    )

    this.player.seekTo(seekTime, true);
  }

  private async regularCall() {
    log('regularCall');

    if (this.isPlaying()) {
      const currentTime = this.player.getCurrentTime();
      log(`video playing, recording time: ${currentTime}`);
      this.lastTime = currentTime;
      if (this.videoDuration - this.lastTime > 5)
        this.socket.emit('set', this.videoId, currentTime, this.videoDuration);
    }
  }

  private incomingUpdate(id: string, time: number) {
    if (id !== this.videoId) return;
    log(`setting time to ${time}`);
    this.lastTime = time;
    if (!this.isPlaying()) this.player.seekTo(this.lastTime, true);
  }

  private reset() {
    this.ready = false;
    this._timeReady = false;
    this._didInteract = this.isMobile; // disable interact check on mobile
    this.lastTime = -1;
    this.videoDuration = null;
  }

  private isPlaying = () => {
    const playerState = this.player.getPlayerState();
    return playerState === 1 || playerState === 3;
  };

  private writePercentToTitle = throttle(() => {
    const duration = this.player.getDuration();
    if (this.lastTime < 0 || duration === 0) return;
    const percent = this.lastTime / duration * 100;
    const title = document.title.replace(/^\d+%\d+[HMS]\s/, '');
    log(`percent: ${percent}`);

    if (isNaN(percent)) return;

    document.title = `${Math.round(percent)}%${getRemainingTime(this.lastTime, duration)} ${title}`;
  }, 2000, { trailing: true, leading: true });
}

export default new VideoTimeManagement();