/**
 * meter.ts — IoT smart-meter simulator (the trust boundary).
 *
 * The physical meter holds a private key (dev account index 4, "meter") that is
 * registered on-chain via MeterOracle.registerDevice(deviceId, signer). It reads
 * delivered energy in watt-hours and ECDSA-signs an EIP-191 personal message over
 * the canonical digest. The MeterOracle contract recovers the signer and only
 * accepts readings whose recovered address == deviceSigner[deviceId].
 *
 * SIGNING (MUST byte-for-byte match MeterOracle.sol):
 *   digest = keccak256(abi.encodePacked(
 *              tradeId, deviceId, energyWh, nonce, meterOracleAddr, chainId))
 *   signature = sign( toEthSignedMessageHash(digest) )   // EIP-191 personal msg
 */
import { ethers } from "ethers";

export interface SignedReading {
  tradeId: bigint;
  /** bytes32 device id (ethers.encodeBytes32String of the human id, e.g. "METER-001"). */
  deviceId: string;
  /** Energy delivered in watt-hours. kWh on-chain = energyWh / 1000. */
  energyWh: bigint;
  /** Replay-protection nonce included in the signed digest. */
  nonce: bigint;
  /** EIP-191 personal-message signature over the digest, from the meter key. */
  signature: string;
  /** The raw digest that was signed (handy for logging / debugging). */
  digest: string;
}

export class SmartMeter {
  private readonly wallet: ethers.Wallet;
  private readonly deviceIdHuman: string;
  /** bytes32 encoding of the human device id, matching the on-chain DEVICE_ID. */
  public readonly deviceId: string;
  private readonly meterOracleAddr: string;
  private readonly chainId: bigint;

  /**
   * @param meterPrivateKey  dev private key of the registered meter signer (index 4)
   * @param deviceIdHuman    e.g. "METER-001" (from deployments.json.deviceId)
   * @param meterOracleAddr  MeterOracle contract address (bound into the digest)
   * @param chainId          EVM chain id (31337 on the local node, bound into the digest)
   */
  constructor(
    meterPrivateKey: string,
    deviceIdHuman: string,
    meterOracleAddr: string,
    chainId: number | bigint
  ) {
    this.wallet = new ethers.Wallet(meterPrivateKey);
    this.deviceIdHuman = deviceIdHuman;
    this.deviceId = ethers.encodeBytes32String(deviceIdHuman);
    this.meterOracleAddr = ethers.getAddress(meterOracleAddr);
    this.chainId = BigInt(chainId);
  }

  /** The meter signer address — must equal MeterOracle.deviceSigner(deviceId). */
  get signerAddress(): string {
    return this.wallet.address;
  }

  get humanId(): string {
    return this.deviceIdHuman;
  }

  /**
   * Produce a signed delivered-energy reading for a trade.
   *
   * For a clean demo all oracle nodes relay the SAME signed reading so they
   * trivially agree (the contract counts votes within +/-1% of each other).
   * `noise` lets you optionally jitter the reading within tolerance; default off.
   *
   * @param tradeId  on-chain trade id
   * @param kwh      whole kWh delivered (the contracted volume for the happy path)
   * @param opts.nonce  override the nonce (default: current ms timestamp)
   * @param opts.noisePct  optional +/- jitter as a fraction (e.g. 0.005 = 0.5%);
   *                       kept strictly under the 1% consensus tolerance.
   */
  async sign(
    tradeId: bigint | number,
    kwh: bigint | number,
    opts: { nonce?: bigint | number; noisePct?: number } = {}
  ): Promise<SignedReading> {
    const tId = BigInt(tradeId);
    let energyWh = BigInt(kwh) * 1000n; // whole kWh -> Wh

    if (opts.noisePct && opts.noisePct > 0) {
      // Clamp jitter to < 1% so it always stays inside consensus tolerance.
      const pct = Math.min(Math.abs(opts.noisePct), 0.009);
      const span = Number(energyWh) * pct;
      const delta = BigInt(Math.round((Math.random() * 2 - 1) * span));
      energyWh += delta;
      if (energyWh < 0n) energyWh = 0n;
    }

    const nonce =
      opts.nonce !== undefined ? BigInt(opts.nonce) : BigInt(Date.now());

    // keccak256(abi.encodePacked(uint256,bytes32,uint256,uint256,address,uint256))
    const digest = ethers.solidityPackedKeccak256(
      ["uint256", "bytes32", "uint256", "uint256", "address", "uint256"],
      [tId, this.deviceId, energyWh, nonce, this.meterOracleAddr, this.chainId]
    );

    // EIP-191 personal-message signature (toEthSignedMessageHash on-chain).
    const signature = await this.wallet.signMessage(ethers.getBytes(digest));

    return { tradeId: tId, deviceId: this.deviceId, energyWh, nonce, signature, digest };
  }
}
