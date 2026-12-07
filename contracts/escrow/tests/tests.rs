//! End-to-end tests of the escrow on a simulated chain. Build first: `cargo concordium build --out concordium-out/module.wasm.v1`.
use ari_escrow::*;
use concordium_smart_contract_testing::*;
use concordium_std::Serial;

const OPERATOR: AccountAddress = AccountAddress([1; 32]);
const FUND: AccountAddress = AccountAddress([2; 32]);
const MAINTAINER: AccountAddress = AccountAddress([3; 32]);
const OWNER: AccountAddress = AccountAddress([4; 32]);
const STRANGER: AccountAddress = AccountAddress([5; 32]);
const FEE: Amount = Amount::from_ccd(100);
const DAY_MS: u64 = 24 * 60 * 60 * 1000;

struct T {
    chain: Chain,
    contract: ContractAddress,
}

impl T {
    fn new() -> T {
        let mut chain = Chain::new();
        for a in [OPERATOR, FUND, MAINTAINER, OWNER, STRANGER] {
            chain.create_account(Account::new(a, Amount::from_ccd(10_000)));
        }
        let module = module_load_v1("./concordium-out/module.wasm.v1").expect("build the module first");
        let deployed = chain.module_deploy_v1(Signer::with_one_key(), OPERATOR, module).unwrap();
        let params = InitParams { fund: FUND, refund_after: Duration::from_millis(30 * DAY_MS) };
        let init = chain
            .contract_init(Signer::with_one_key(), OPERATOR, Energy::from(10_000), InitContractPayload {
                amount: Amount::zero(),
                mod_ref: deployed.module_reference,
                init_name: OwnedContractName::new_unchecked("init_ari_escrow".into()),
                param: OwnedParameter::from_serial(&params).unwrap(),
            })
            .unwrap();
        T { chain, contract: init.contract_address }
    }

    fn call<P: Serial>(&mut self, by: AccountAddress, name: &str, amount: Amount, p: &P) -> Result<ContractInvokeSuccess, ContractInvokeError> {
        self.chain.contract_update(Signer::with_one_key(), by, Address::Account(by), Energy::from(20_000), UpdateContractPayload {
            amount,
            address: self.contract,
            receive_name: OwnedReceiveName::new_unchecked(format!("ari_escrow.{name}")),
            message: OwnedParameter::from_serial(p).unwrap(),
        })
    }

    fn maintainer(&mut self, by: AccountAddress, project: &str, maintainer: AccountAddress) -> bool {
        self.call(by, "set_maintainer", Amount::zero(), &MaintainerParams { project: project.into(), maintainer }).is_ok()
    }

    fn deposit(&mut self, by: AccountAddress, report: u64, project: &str, amount: Amount) -> bool {
        self.call(by, "deposit", amount, &DepositParams { report, project: project.into(), owner: OWNER }).is_ok()
    }

    fn decide(&mut self, by: AccountAddress, report: u64, decision: Decision) -> bool {
        self.call(by, "decide", Amount::zero(), &DecideParams { report, decision }).is_ok()
    }

    fn balance(&self, a: AccountAddress) -> Amount {
        self.chain.account_balance_available(a).unwrap()
    }

    fn ready() -> T {
        let mut t = T::new();
        assert!(t.maintainer(OPERATOR, "demo", MAINTAINER));
        assert!(t.deposit(OPERATOR, 1, "demo", FEE));
        t
    }
}

#[test]
fn only_the_operator_registers_a_maintainer_once_then_only_the_maintainer_hands_it_on() {
    let mut t = T::new();
    assert!(!t.maintainer(STRANGER, "demo", STRANGER), "a stranger can't claim a project");
    assert!(t.maintainer(OPERATOR, "demo", MAINTAINER));
    assert!(!t.maintainer(OPERATOR, "demo", OPERATOR), "the operator can't take the project over afterwards");
    assert!(t.maintainer(MAINTAINER, "demo", STRANGER), "the maintainer can hand it on");
    assert!(!t.maintainer(OPERATOR, &"x".repeat(65), MAINTAINER), "project ids are short");
}

#[test]
fn deposits_only_from_the_operator_for_projects_with_a_maintainer_once_per_report() {
    let mut t = T::new();
    assert!(!t.deposit(OPERATOR, 1, "demo", FEE), "no maintainer registered yet");
    assert!(t.maintainer(OPERATOR, "demo", MAINTAINER));
    assert!(!t.deposit(STRANGER, 1, "demo", FEE), "only the operator deposits");
    assert!(!t.deposit(OPERATOR, 1, "demo", Amount::zero()), "no empty deposits");
    assert!(t.deposit(OPERATOR, 1, "demo", FEE));
    assert!(!t.deposit(OPERATOR, 1, "demo", FEE), "one deposit per report");
    assert_eq!(t.chain.contract_balance(t.contract), Some(FEE));
}

#[test]
fn valid_refunds_the_owner_once_and_only_the_maintainer_decides() {
    let mut t = T::ready();
    assert!(!t.decide(OPERATOR, 1, Decision::Valid), "the operator can't decide");
    assert!(!t.decide(STRANGER, 1, Decision::Valid));
    assert!(!t.decide(OWNER, 1, Decision::Valid), "the owner can't refund itself");
    assert!(!t.decide(MAINTAINER, 1, Decision::Expired), "expiry is not the maintainer's call");
    let before = t.balance(OWNER); // after its own failed try (that cost it gas)
    assert!(t.decide(MAINTAINER, 1, Decision::Valid));
    assert_eq!(t.balance(OWNER), before + FEE);
    assert!(!t.decide(MAINTAINER, 1, Decision::Junk), "a decision is final");
    assert_eq!(t.chain.contract_balance(t.contract), Some(Amount::zero()));
}

#[test]
fn duplicate_refunds_the_owner_and_junk_pays_the_fixed_fund() {
    let mut t = T::ready();
    assert!(t.deposit(OPERATOR, 2, "demo", FEE));
    let (owner, fund, maintainer) = (t.balance(OWNER), t.balance(FUND), t.balance(MAINTAINER));
    assert!(t.decide(MAINTAINER, 1, Decision::Duplicate));
    assert!(t.decide(MAINTAINER, 2, Decision::Junk));
    assert_eq!(t.balance(OWNER), owner + FEE);
    assert_eq!(t.balance(FUND), fund + FEE);
    assert!(t.balance(MAINTAINER) < maintainer, "the maintainer only paid gas, never received the fee");
}

#[test]
fn anyone_refunds_an_undecided_report_after_the_wait_never_before() {
    let mut t = T::ready();
    let before = t.balance(OWNER);
    assert!(t.call(STRANGER, "refund_expired", Amount::zero(), &1u64).is_err(), "too early");
    t.chain.tick_block_time(Duration::from_millis(30 * DAY_MS)).unwrap();
    assert!(t.call(STRANGER, "refund_expired", Amount::zero(), &1u64).is_ok());
    assert_eq!(t.balance(OWNER), before + FEE);
    assert!(!t.decide(MAINTAINER, 1, Decision::Junk), "settled: no later decision");
    assert!(t.call(STRANGER, "refund_expired", Amount::zero(), &1u64).is_err(), "and no second refund");
}

#[test]
fn a_handed_on_project_is_decided_by_the_new_maintainer_only() {
    let mut t = T::ready();
    assert!(t.maintainer(MAINTAINER, "demo", STRANGER));
    assert!(!t.decide(MAINTAINER, 1, Decision::Valid));
    assert!(t.decide(STRANGER, 1, Decision::Valid));
}
