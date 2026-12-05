// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title AuthenticityRegistry
/// @notice Public, append-only anchor for the AuthenTrace supply chain ledger.
/// @dev Supply chain events stay off-chain because they carry commercial data. At a fixed interval
///      the platform puts the hashes of new events into a Merkle tree and anchors the root here.
///      Anyone holding an event and its Merkle proof can then check against this contract, without
///      trusting the platform, that the event existed at the anchoring time and has not changed.
///
///      Leaves are `keccak256(eventHash)` and inner nodes hash sorted pairs, the scheme used by
///      OpenZeppelin's {MerkleProof} and by the platform's TypeScript core package.
///
///      Lot recalls are published here as well, so a recall stays visible even if the platform is not.
contract AuthenticityRegistry is AccessControl {
    /// @notice May anchor Merkle roots (held by the platform's anchoring service).
    bytes32 public constant ANCHOR_ROLE = keccak256("ANCHOR_ROLE");
    /// @notice May publish lot recalls (the platform, on behalf of manufacturers and regulators).
    bytes32 public constant RECALL_ROLE = keccak256("RECALL_ROLE");

    struct Anchor {
        uint64 sequence;
        uint64 anchoredAt;
        uint64 blockNumber;
        uint32 eventCount;
    }

    struct Recall {
        uint64 recalledAt;
        address recalledBy;
        string reason;
    }

    /// @notice Number of roots anchored so far. Each anchor's `sequence` is its 1-based position.
    uint64 public anchorCount;
    /// @notice Total supply chain events covered by all anchored roots.
    uint256 public totalEventsAnchored;

    mapping(bytes32 root => Anchor) private _anchors;
    mapping(bytes32 lotKey => Recall) private _recalls;

    event RootAnchored(bytes32 indexed root, uint64 indexed sequence, uint32 eventCount, string metadataURI);
    event LotRecalled(bytes32 indexed lotKey, address indexed recalledBy, string reason);

    error ZeroAddress();
    error EmptyRoot();
    error NoEvents();
    error AlreadyAnchored(bytes32 root);
    error EmptyLotKey();
    error EmptyReason();
    error AlreadyRecalled(bytes32 lotKey);

    /// @param admin Receives DEFAULT_ADMIN_ROLE and can grant or revoke the other roles.
    /// @param operator The platform's service wallet: receives ANCHOR_ROLE and RECALL_ROLE.
    constructor(address admin, address operator) {
        if (admin == address(0) || operator == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ANCHOR_ROLE, operator);
        _grantRole(RECALL_ROLE, operator);
    }

    /// @notice Anchors the Merkle root of a batch of supply chain events.
    /// @param root Merkle root over the batch's event hashes.
    /// @param eventCount Number of events (leaves) in the tree.
    /// @param metadataURI Optional pointer to the batch's public listing.
    /// @return sequence 1-based position of this anchor.
    function anchor(bytes32 root, uint32 eventCount, string calldata metadataURI)
        external
        onlyRole(ANCHOR_ROLE)
        returns (uint64 sequence)
    {
        if (root == bytes32(0)) revert EmptyRoot();
        if (eventCount == 0) revert NoEvents();
        if (_anchors[root].anchoredAt != 0) revert AlreadyAnchored(root);

        sequence = ++anchorCount;
        totalEventsAnchored += eventCount;
        _anchors[root] = Anchor({
            sequence: sequence,
            anchoredAt: uint64(block.timestamp),
            blockNumber: uint64(block.number),
            eventCount: eventCount
        });
        emit RootAnchored(root, sequence, eventCount, metadataURI);
    }

    /// @notice Anchor details for a root. All fields are zero when the root was never anchored.
    function getAnchor(bytes32 root) external view returns (Anchor memory) {
        return _anchors[root];
    }

    function isAnchored(bytes32 root) public view returns (bool) {
        return _anchors[root].anchoredAt != 0;
    }

    /// @notice True when `eventHash` belongs to the anchored tree with root `root`.
    /// @param root An anchored Merkle root.
    /// @param eventHash SHA-256 hash of the event's canonical JSON payload.
    /// @param proof Sibling hashes from the leaf up to the root.
    function verifyEvent(bytes32 root, bytes32 eventHash, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        if (!isAnchored(root)) return false;
        return MerkleProof.verifyCalldata(proof, root, keccak256(abi.encodePacked(eventHash)));
    }

    /// @notice Publishes a lot recall. A lot can be recalled once; the record cannot be changed.
    /// @param lotKey keccak256("<gtin>|<lot>"), computable by anyone from the printed pack.
    /// @param reason Human-readable reason shown to consumers.
    function recall(bytes32 lotKey, string calldata reason) external onlyRole(RECALL_ROLE) {
        if (lotKey == bytes32(0)) revert EmptyLotKey();
        if (bytes(reason).length == 0) revert EmptyReason();
        if (_recalls[lotKey].recalledAt != 0) revert AlreadyRecalled(lotKey);

        _recalls[lotKey] =
            Recall({recalledAt: uint64(block.timestamp), recalledBy: msg.sender, reason: reason});
        emit LotRecalled(lotKey, msg.sender, reason);
    }

    function getRecall(bytes32 lotKey) external view returns (Recall memory) {
        return _recalls[lotKey];
    }

    function isRecalled(bytes32 lotKey) external view returns (bool) {
        return _recalls[lotKey].recalledAt != 0;
    }
}
