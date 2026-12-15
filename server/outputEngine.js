const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');
const { Packet: SacnPacket, getMulticastGroup, DEFAULT_PORT: SACN_PORT } = require('e131/lib/e131');
const config = require('./config');
const dmxEngine = require('./dmxEngine');

const UNIVERSE_SIZE = 512;
const MAX_FPS = 44; // DMX512 cannot refresh a full universe faster than this
const ERROR_LOG_INTERVAL_MS = 5000;
// Set DMX_DEBUG_OUTPUT=1 to log transmitted channel values (about once a second).
const DEBUG_OUTPUT = process.env.DMX_DEBUG_OUTPUT === '1';

function getLocalIPv4Addresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach((name) => {
    (interfaces[name] || []).forEach((iface) => {
      if (iface.family === 'IPv4') addresses.push({ address: iface.address, internal: iface.internal });
    });
  });
  return addresses;
}

// Find the first non-internal IPv4 address for multicast binding
function getDefaultMulticastInterface() {
  const external = getLocalIPv4Addresses().find(entry => !entry.internal);
  return external ? external.address : null;
}

function isBroadcastAddress(address) {
  return address === '255.255.255.255' || String(address).endsWith('.255');
}

class OutputEngine {
  constructor() {
    this.socket = null;
    this.socketKey = null;
    this.packets = {};  // sACN packets are reused so sequence numbers keep counting
    this.interval = null;
    this.restartTimer = null;
    this.running = false;
    this.frameCount = 0;
    this.lastErrorLogAt = {};
    // sACN receivers identify a source by its CID, so keep one per run.
    this.cid = crypto.randomBytes(16);
  }

  // Log a recurring problem at most once every few seconds, so a persistent
  // network fault cannot flood the log at the frame rate.
  reportError(key, message) {
    const now = Date.now();
    if (now - (this.lastErrorLogAt[key] || 0) < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLogAt[key] = now;
    console.error(`[Output] ${message}`);
  }

  start() {
    if (this.running) {
      this.stop();
    }

    const cfg = config.get();
    const requestedFps = Number(cfg.network?.outputFps);
    const fps = Number.isFinite(requestedFps) && requestedFps >= 1 ? Math.min(MAX_FPS, requestedFps) : 30;

    this.running = true;

    this.interval = setInterval(() => {
      // One bad frame must never take the whole server down mid-show.
      try {
        this.sendFrame();
      } catch (error) {
        this.reportError('frame', `Frame failed: ${error.message}`);
      }
    }, 1000 / fps);

    console.log(`Output engine started at ${fps} fps (${cfg.network?.protocol})`);
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.closeSocket();
    this.packets = {};
    this.running = false;
    console.log('Output engine stopped');
  }

  closeSocket() {
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    this.socketKey = null;
    try {
      socket.removeAllListeners('error');
      socket.on('error', () => {});
      socket.close();
    } catch (error) {
      // Already closed.
    }
  }

  // One UDP socket carries every universe. It is rebuilt only when the
  // settings that affect it change.
  getSocket(protocol, requestedBindAddress, multicast) {
    const key = `${protocol}|${requestedBindAddress || ''}|${multicast ? 'm' : 'u'}`;
    if (this.socket && this.socketKey === key) return this.socket;
    this.closeSocket();

    // A bind address saved on another machine, or before the network changed,
    // would otherwise fail silently. Fall back to the default interface and say so.
    let bindAddress = requestedBindAddress || '';
    if (bindAddress && !getLocalIPv4Addresses().some(entry => entry.address === bindAddress)) {
      this.reportError('bind', `Output interface ${bindAddress} is not on this computer; using the default interface instead. Update it in Settings > Network.`);
      bindAddress = '';
    }

    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', (error) => {
      this.reportError('socket', `Network output error: ${error.message}`);
      if (this.socket === socket) {
        // Drop it; the next frame builds a fresh socket.
        this.closeSocket();
      }
    });

    const multicastInterface = bindAddress || getDefaultMulticastInterface();
    socket.bind(0, bindAddress || undefined, () => {
      try {
        socket.setBroadcast(true);
        if (protocol === 'sacn' && multicast) {
          socket.setMulticastTTL(64);
          if (multicastInterface) socket.setMulticastInterface(multicastInterface);
        }
        console.log(`[Output] ${protocol} sending from ${bindAddress || 'default interface'}`);
      } catch (error) {
        this.reportError('socket-options', `Could not configure network output: ${error.message}`);
      }
    });
    // Never let the output socket alone keep the process alive at shutdown.
    socket.unref();

    this.socket = socket;
    this.socketKey = key;
    return socket;
  }

  send(socket, buffer, port, host, label) {
    socket.send(buffer, port, host, (error) => {
      if (error) {
        this.reportError(`send:${label}`, `${label} send failed: ${error.message}`);
      }
    });
  }

  sendFrame() {
    const cfg = config.get();
    const universes = dmxEngine.computeOutput();
    this.frameCount += 1;

    if (cfg.network.protocol === 'sacn') {
      this.sendSACN(cfg, universes);
    } else if (cfg.network.protocol === 'artnet') {
      this.sendArtNet(cfg, universes);
    }

    if (DEBUG_OUTPUT && this.frameCount % 30 === 0) {
      Object.keys(universes).forEach((key) => {
        const active = [];
        universes[key].forEach((value, index) => {
          if (value > 0) active.push(`${index + 1}=${value}`);
        });
        console.log(`[Output debug] ${key}: ${active.join(' ') || 'all zero'}`);
      });
    }
  }

  getSacnPacket(key, universe) {
    if (!this.packets[key]) {
      const packet = new SacnPacket(UNIVERSE_SIZE);
      packet.setCID(this.cid);
      packet.setSourceName('DMX Dashboard');
      packet.setUniverse(universe);
      this.packets[key] = packet;
    }
    return this.packets[key];
  }

  sendSACN(cfg, universes) {
    const sacnCfg = cfg.network.sacn || {};
    const multicast = sacnCfg.multicast !== false;
    const destinations = Array.isArray(sacnCfg.unicastDestinations)
      ? sacnCfg.unicastDestinations.filter(dest => typeof dest === 'string' && dest.trim())
      : [];
    const requestedPriority = Number(sacnCfg.priority);
    const priority = Number.isInteger(requestedPriority) && requestedPriority >= 0 && requestedPriority <= 200
      ? requestedPriority
      : 100;

    if (!multicast && destinations.length === 0) {
      if (Object.keys(universes).length > 0) {
        this.reportError('sacn-dest', 'sACN is set to unicast but no destinations are configured');
      }
      return;
    }

    const socket = this.getSocket('sacn', sacnCfg.bindAddress, multicast);
    const usedPackets = new Set();

    Object.keys(universes).forEach(universeKey => {
      const universe = Number(universeKey);
      // sACN universes are 1-63999. Anything else (such as an Art-Net key) is skipped.
      if (!Number.isInteger(universe) || universe < 1 || universe > 63999) return;
      const dmxData = universes[universeKey];
      const targets = multicast ? [getMulticastGroup(universe)] : destinations;

      targets.forEach(host => {
        const packetKey = `${universe}|${host}`;
        usedPackets.add(packetKey);
        const packet = this.getSacnPacket(packetKey, universe);
        const slotsData = packet.getSlotsData();
        for (let i = 0; i < UNIVERSE_SIZE; i++) {
          slotsData[i] = dmxData[i] || 0;
        }
        packet.setPriority(priority);
        this.send(socket, Buffer.from(packet.getBuffer()), SACN_PORT, host, `sACN universe ${universe} to ${host}`);
        // A copy was sent, so advancing here gives each frame the next
        // sequence number exactly once.
        packet.incrementSequenceNumber();
      });
    });

    Object.keys(this.packets).forEach(key => {
      if (!usedPackets.has(key)) delete this.packets[key];
    });
  }

  sendArtNet(cfg, universes) {
    const artnetCfg = cfg.network.artnet || {};
    const requestedPort = Number(artnetCfg.port);
    const port = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort < 65536 ? requestedPort : 6454;
    const destination = artnetCfg.destination || '255.255.255.255';
    const socket = this.getSocket('artnet', artnetCfg.bindAddress, isBroadcastAddress(destination));

    Object.keys(universes).forEach(universeKey => {
      // Keys look like artnet_<net>_<subnet>_<universe>; anything else is not Art-Net.
      const match = /^artnet_(\d+)_(\d+)_(\d+)$/.exec(universeKey);
      if (!match) return;
      const net = Number(match[1]);
      const subnet = Number(match[2]);
      const universe = Number(match[3]);
      const packet = this.createArtNetPacket(net, subnet, universe, universes[universeKey]);
      this.send(socket, packet, port, destination, `Art-Net ${net}/${subnet}/${universe}`);
    });
  }

  createArtNetPacket(net, subnet, universe, dmxData) {
    // Art-Net packet structure
    const packet = Buffer.alloc(18 + UNIVERSE_SIZE);

    // Header
    packet.write('Art-Net\0', 0, 8);

    // OpCode (0x5000 = OpDmx in little-endian)
    packet.writeUInt16LE(0x5000, 8);

    // Protocol version (14)
    packet.writeUInt16BE(14, 10);

    // Sequence (0 = no sequencing)
    packet.writeUInt8(0, 12);

    // Physical port
    packet.writeUInt8(0, 13);

    // Universe (SubUni combined)
    const portAddress = ((net & 0x7F) << 8) | ((subnet & 0x0F) << 4) | (universe & 0x0F);
    packet.writeUInt16LE(portAddress, 14);

    // Length (512 in big-endian)
    packet.writeUInt16BE(UNIVERSE_SIZE, 16);

    // DMX data
    for (let i = 0; i < UNIVERSE_SIZE; i++) {
      packet[18 + i] = dmxData[i] || 0;
    }

    return packet;
  }

  // Several config saves in quick succession collapse into one restart.
  restart() {
    this.stop();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, 100);
  }
}

module.exports = new OutputEngine();
