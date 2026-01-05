/**
 * BBA - WebRTC Module
 * PeerJSを使用したP2P接続とシグナリングの管理
 */

class RTCManager {
    constructor(settingsManager) {
        this.settings = settingsManager;
        this.peerConnections = new Map();
        this.dataChannels = new Map();
        this.localStream = null;
        this.callbacks = new Map();

        // PeerJS Instance (シグナリング用)
        this.peer = null;
        this.connections = new Map(); // PeerID -> DataConnection/MediaConnection
    }

    /**
     * ローカルストリームを設定
     */
    setLocalStream(stream) {
        this.localStream = stream;

        // ストリームのトラックが差し替えられた際のリスナー
        if (window.bbaApp && window.bbaApp.media) {
            window.bbaApp.media.on('trackReplaced', ({ kind, track }) => {
                this.replaceTrack(kind, track);
            });
        }
    }

    /**
     * 通話中のピア全員のトラックを差し替える
     */
    replaceTrack(kind, newTrack) {
        console.log(`RTC: Replacing ${kind} track for all peers`);
        for (const [peerId, call] of this.peerConnections) {
            if (call.peerConnection) {
                const senders = call.peerConnection.getSenders();
                const sender = senders.find(s => s.track && s.track.kind === kind);
                if (sender) {
                    sender.replaceTrack(newTrack);
                }
            }
        }
    }

    /**
     * PeerJSの初期化とシグナリング開始
     */
    async initPeer(roomId) {
        // Room IDを元にPeerIDを生成（簡易的なハッシュ化やプレフィックス付け）
        // PeerJSサーバー上で他と衝突しないように工夫が必要
        const peerId = `bba-${roomId}-${Math.random().toString(36).substr(2, 6)}`;

        this.peer = new Peer(peerId, {
            debug: 1,
            config: {
                iceServers: [
                    { urls: 'stun:stun.l.google.com:19302' },
                    { urls: 'stun:stun1.l.google.com:19302' },
                    { urls: 'stun:stun2.l.google.com:19302' },
                    { urls: 'stun:stun3.l.google.com:19302' },
                    { urls: 'stun:stun4.l.google.com:19302' },
                    { urls: 'stun:stun.ekiga.net' },
                    { urls: 'stun:stun.ideasip.com' },
                    { urls: 'stun:stun.rixos.com' },
                    { urls: 'stun:stun.schlund.de' },
                    { urls: 'stun:stun.voiparound.com' },
                    { urls: 'stun:stun.voipbuster.com' },
                    { urls: 'stun:stun.voipstunt.com' },
                    { urls: 'stun:stun.voxgratia.org' }
                ],
                iceCandidatePoolSize: 10
            }
        });

        return new Promise((resolve, reject) => {
            this.peer.on('open', (id) => {
                console.log('My Peer ID:', id);
                this.peerId = id;
                this.roomId = roomId;
                this.setupIncomingHandlers();
                resolve(id);
            });

            this.peer.on('error', (err) => {
                console.error('PeerJS Error:', err);
                reject(err);
            });
        });
    }

    /**
     * 他の参加者に接続（メッシュネットワーク構築）
     */
    async connectToPeer(targetPeerId) {
        if (!this.peer || this.connections.has(targetPeerId)) return;

        console.log('Connecting to:', targetPeerId);

        // 1. Data Connection (チャット等用)
        const dataConn = this.peer.connect(targetPeerId, {
            label: 'bba-chat',
            serialization: 'json'
        });
        this.setupDataConnection(targetPeerId, dataConn);

        // 2. Media Connection (ビデオ/音声用)
        if (this.localStream) {
            const mediaCall = this.peer.call(targetPeerId, this.localStream);
            this.setupMediaCall(targetPeerId, mediaCall);
        }
    }

    /**
     * 着信ハンドラのセットアップ
     */
    setupIncomingHandlers() {
        // Data Connection着信
        this.peer.on('connection', (conn) => {
            console.log('Incoming Data Connection from:', conn.peer);
            this.setupDataConnection(conn.peer, conn);
        });

        // Media Call着信
        this.peer.on('call', (call) => {
            console.log('Incoming Media Call from:', call.peer);
            call.answer(this.localStream);
            this.setupMediaCall(call.peer, call);
        });

        // 他のユーザーが部屋にいるか確認するためのDiscovery（本来はサーバーが必要だが、ここではBroadcastChannelを補助的に使うか、IDの命名規則で対応）
    }

    /**
     * データ接続のセットアップ
     */
    setupDataConnection(peerId, conn) {
        conn.on('open', () => {
            console.log('Data channel opened with:', peerId);
            this.dataChannels.set(peerId, conn);
            this.emit('dataChannelOpen', { peerId });
        });

        conn.on('data', (data) => {
            this.emit('dataChannelMessage', { peerId, data });
        });

        conn.on('close', () => {
            console.log('Data channel closed:', peerId);
            this.handleDisconnection(peerId);
        });

        conn.on('error', (err) => {
            console.error('Data channel error:', peerId, err);
        });
    }

    /**
     * メディア通話のセットアップ
     */
    setupMediaCall(peerId, call) {
        call.on('stream', (remoteStream) => {
            console.log('Received remote stream from:', peerId);
            this.emit('remoteTrack', {
                peerId,
                streams: [remoteStream]
            });
        });

        call.on('close', () => {
            console.log('Media call closed:', peerId);
            this.handleDisconnection(peerId);
        });

        call.on('error', (err) => {
            console.error('Media call error:', peerId, err);
        });

        this.peerConnections.set(peerId, call);
    }

    /**
     * 全ピアにブロードキャスト
     */
    broadcast(message) {
        for (const [peerId, channel] of this.dataChannels) {
            if (channel.open) {
                channel.send(message);
            }
        }
    }

    /**
     * 切断処理
     */
    handleDisconnection(peerId) {
        this.emit('peerDisconnected', { peerId });
        this.removePeer(peerId);
    }

    /**
     * ピアを削除
     */
    removePeer(peerId) {
        this.peerConnections.delete(peerId);
        this.dataChannels.delete(peerId);
    }

    /**
     * 全接続をクローズ
     */
    closeAll() {
        if (this.peer) {
            this.peer.destroy();
        }
        this.peerConnections.clear();
        this.dataChannels.clear();
    }

    /**
     * イベントリスナー登録
     */
    on(event, callback) {
        if (!this.callbacks.has(event)) {
            this.callbacks.set(event, []);
        }
        this.callbacks.get(event).push(callback);
    }

    /**
     * イベント発火
     */
    emit(event, data) {
        const callbacks = this.callbacks.get(event) || [];
        callbacks.forEach(cb => cb(data));
    }
}

// PeerJSを利用した複数人対応用シグナリングマネージャ
class PeerSignaling {
    constructor(roomId, rtcManager) {
        this.roomId = roomId;
        this.rtc = rtcManager;
        this.peerId = null;

        // 部屋の参加者を管理するためのBroadcastChannel (同一ブラウザ内用, 実際はPub/Subサーバー等が望ましい)
        // ここではDiscoveryのために一時的に使用
        this.discoveryChannel = new BroadcastChannel(`bba_discovery_${roomId}`);

        this.init();
    }

    async init() {
        this.peerId = await this.rtc.initPeer(this.roomId);

        //Discovery受信
        this.discoveryChannel.onmessage = (event) => {
            const { type, peerId } = event.data;
            if (peerId === this.peerId) return;

            if (type === 'hello') {
                console.log('Discovery: someone said hello:', peerId);
                // 相手に自分の存在を知らせる
                this.discoveryChannel.postMessage({ type: 'welcome', peerId: this.peerId });
                // 接続を試行
                this.rtc.connectToPeer(peerId);
            } else if (type === 'welcome') {
                console.log('Discovery: someone said welcome:', peerId);
                this.rtc.connectToPeer(peerId);
            }
        };

        // 参加を通知
        this.broadcastArrival();
    }

    broadcastArrival() {
        console.log('Signaling: broadcasting arrival...');
        this.discoveryChannel.postMessage({ type: 'hello', peerId: this.peerId });
    }

    close() {
        this.discoveryChannel.close();
    }
}

// Export
window.NextMeet = window.NextMeet || {};
window.NextMeet.RTCManager = RTCManager;
window.NextMeet.PeerSignaling = PeerSignaling;

