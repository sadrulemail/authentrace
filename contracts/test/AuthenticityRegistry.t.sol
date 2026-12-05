// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {AuthenticityRegistry} from "../src/AuthenticityRegistry.sol";

contract AuthenticityRegistryTest is Test {
    AuthenticityRegistry internal registry;

    address internal admin = makeAddr("admin");
    address internal operator = makeAddr("operator");
    address internal stranger = makeAddr("stranger");

    // Cross-implementation vector, produced by packages/core/test/merkle.test.ts:
    // events sha256("a"), sha256("b"), sha256("c").
    bytes32 internal constant VECTOR_ROOT =
        0x074e7e79ec6d8b64ed0de5b0f0044f461a3a5bb9a6e17af91bea4f2a285eca05;
    bytes32 internal constant PROOF_A_0 = 0x44d052ca287210b65c15c264a3e440afdacfc0b89767162282ecae00ccba52f7;
    bytes32 internal constant PROOF_A_1 = 0x3cd6e2901da2e2b4e32d557ee0a9e0cf4b5905854c6520eaedc88fe1ad2f2d9f;
    bytes32 internal constant PROOF_C_0 = 0xb6941c09978bcd65a3f08bd8d5b1814103b4d66c68e5756f63af6de43717bcea;

    bytes32 internal constant LOT_KEY = keccak256("09506000134352|LOT-1");

    function setUp() public {
        registry = new AuthenticityRegistry(admin, operator);
    }

    // ---------------------------------------------------------------- deployment

    function test_Constructor_GrantsRoles() public view {
        assertTrue(registry.hasRole(registry.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(registry.hasRole(registry.ANCHOR_ROLE(), operator));
        assertTrue(registry.hasRole(registry.RECALL_ROLE(), operator));
        assertFalse(registry.hasRole(registry.ANCHOR_ROLE(), admin));
    }

    function test_Constructor_RejectsZeroAddresses() public {
        vm.expectRevert(AuthenticityRegistry.ZeroAddress.selector);
        new AuthenticityRegistry(address(0), operator);
        vm.expectRevert(AuthenticityRegistry.ZeroAddress.selector);
        new AuthenticityRegistry(admin, address(0));
    }

    // ---------------------------------------------------------------- anchoring

    function test_Anchor_StoresRootAndEmits() public {
        vm.warp(1_700_000_000);
        vm.roll(42);
        vm.expectEmit(address(registry));
        emit AuthenticityRegistry.RootAnchored(VECTOR_ROOT, 1, 3, "ipfs://batch-1");

        vm.prank(operator);
        uint64 sequence = registry.anchor(VECTOR_ROOT, 3, "ipfs://batch-1");

        assertEq(sequence, 1);
        assertEq(registry.anchorCount(), 1);
        assertEq(registry.totalEventsAnchored(), 3);
        assertTrue(registry.isAnchored(VECTOR_ROOT));
        AuthenticityRegistry.Anchor memory stored = registry.getAnchor(VECTOR_ROOT);
        assertEq(stored.sequence, 1);
        assertEq(stored.anchoredAt, 1_700_000_000);
        assertEq(stored.blockNumber, 42);
        assertEq(stored.eventCount, 3);
    }

    function test_Anchor_IncrementsSequence() public {
        vm.startPrank(operator);
        registry.anchor(keccak256("root-1"), 10, "");
        uint64 second = registry.anchor(keccak256("root-2"), 5, "");
        vm.stopPrank();
        assertEq(second, 2);
        assertEq(registry.totalEventsAnchored(), 15);
    }

    function test_Anchor_RevertsForNonOperator() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, registry.ANCHOR_ROLE()
            )
        );
        vm.prank(stranger);
        registry.anchor(VECTOR_ROOT, 3, "");
    }

    function test_Anchor_RevertsOnEmptyRootOrNoEvents() public {
        vm.startPrank(operator);
        vm.expectRevert(AuthenticityRegistry.EmptyRoot.selector);
        registry.anchor(bytes32(0), 1, "");
        vm.expectRevert(AuthenticityRegistry.NoEvents.selector);
        registry.anchor(VECTOR_ROOT, 0, "");
        vm.stopPrank();
    }

    function test_Anchor_CannotOverwriteARoot() public {
        vm.startPrank(operator);
        registry.anchor(VECTOR_ROOT, 3, "");
        vm.expectRevert(abi.encodeWithSelector(AuthenticityRegistry.AlreadyAnchored.selector, VECTOR_ROOT));
        registry.anchor(VECTOR_ROOT, 99, "");
        vm.stopPrank();
        assertEq(registry.getAnchor(VECTOR_ROOT).eventCount, 3);
    }

    function testFuzz_Anchor_AnyNonZeroRoot(bytes32 root, uint32 eventCount) public {
        vm.assume(root != bytes32(0) && eventCount > 0);
        vm.prank(operator);
        registry.anchor(root, eventCount, "");
        assertTrue(registry.isAnchored(root));
        assertEq(registry.totalEventsAnchored(), eventCount);
    }

    // ---------------------------------------------------------------- Merkle proofs

    function test_VerifyEvent_MatchesTypeScriptVector() public {
        bytes32 a = sha256(bytes("a"));
        bytes32 b = sha256(bytes("b"));
        bytes32 c = sha256(bytes("c"));

        // Independently rebuild the tree the way @authentrace/core does.
        bytes32 left = _hashPair(_leaf(a), _leaf(b));
        assertEq(_hashPair(left, _leaf(c)), VECTOR_ROOT);

        vm.prank(operator);
        registry.anchor(VECTOR_ROOT, 3, "");

        bytes32[] memory proofA = new bytes32[](2);
        proofA[0] = PROOF_A_0;
        proofA[1] = PROOF_A_1;
        assertTrue(registry.verifyEvent(VECTOR_ROOT, a, proofA));

        bytes32[] memory proofC = new bytes32[](1);
        proofC[0] = PROOF_C_0;
        assertTrue(registry.verifyEvent(VECTOR_ROOT, c, proofC));

        // Right proof, wrong event.
        assertFalse(registry.verifyEvent(VECTOR_ROOT, b, proofC));
        // An inner node cannot pass as an event.
        assertFalse(registry.verifyEvent(VECTOR_ROOT, left, proofC));
    }

    function test_VerifyEvent_FalseForUnanchoredRoot() public view {
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = PROOF_C_0;
        assertFalse(registry.verifyEvent(VECTOR_ROOT, sha256(bytes("c")), proof));
    }

    function testFuzz_VerifyEvent_TwoLeafTree(bytes32 first, bytes32 second) public {
        vm.assume(first != second);
        bytes32 root = _hashPair(_leaf(first), _leaf(second));
        vm.assume(root != bytes32(0));
        vm.prank(operator);
        registry.anchor(root, 2, "");

        bytes32[] memory proof = new bytes32[](1);
        proof[0] = _leaf(second);
        assertTrue(registry.verifyEvent(root, first, proof));
        proof[0] = _leaf(first);
        assertTrue(registry.verifyEvent(root, second, proof));
    }

    // ---------------------------------------------------------------- recalls

    function test_Recall_StoresAndEmits() public {
        vm.warp(1_750_000_000);
        vm.expectEmit(address(registry));
        emit AuthenticityRegistry.LotRecalled(LOT_KEY, operator, "Failed dissolution test");

        vm.prank(operator);
        registry.recall(LOT_KEY, "Failed dissolution test");

        assertTrue(registry.isRecalled(LOT_KEY));
        AuthenticityRegistry.Recall memory stored = registry.getRecall(LOT_KEY);
        assertEq(stored.recalledAt, 1_750_000_000);
        assertEq(stored.recalledBy, operator);
        assertEq(stored.reason, "Failed dissolution test");
    }

    function test_Recall_RevertsForNonRecaller() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, registry.RECALL_ROLE()
            )
        );
        vm.prank(stranger);
        registry.recall(LOT_KEY, "reason");
    }

    function test_Recall_ValidatesInput() public {
        vm.startPrank(operator);
        vm.expectRevert(AuthenticityRegistry.EmptyLotKey.selector);
        registry.recall(bytes32(0), "reason");
        vm.expectRevert(AuthenticityRegistry.EmptyReason.selector);
        registry.recall(LOT_KEY, "");
        vm.stopPrank();
    }

    function test_Recall_IsFinal() public {
        vm.startPrank(operator);
        registry.recall(LOT_KEY, "first");
        vm.expectRevert(abi.encodeWithSelector(AuthenticityRegistry.AlreadyRecalled.selector, LOT_KEY));
        registry.recall(LOT_KEY, "second");
        vm.stopPrank();
        assertEq(registry.getRecall(LOT_KEY).reason, "first");
    }

    // ---------------------------------------------------------------- role management

    function test_Admin_CanRotateTheOperator() public {
        address newOperator = makeAddr("newOperator");
        bytes32 anchorRole = registry.ANCHOR_ROLE();
        vm.startPrank(admin);
        registry.grantRole(anchorRole, newOperator);
        registry.revokeRole(anchorRole, operator);
        vm.stopPrank();

        vm.prank(newOperator);
        registry.anchor(VECTOR_ROOT, 3, "");

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, operator, anchorRole
            )
        );
        vm.prank(operator);
        registry.anchor(keccak256("other"), 1, "");
    }

    // ---------------------------------------------------------------- helpers

    function _leaf(bytes32 eventHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(eventHash));
    }

    function _hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }
}
