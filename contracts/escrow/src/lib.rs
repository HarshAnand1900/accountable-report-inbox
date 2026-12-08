//! Escrow for the Accountable Report Inbox: holds each report's CCD review fee until the project's maintainer decides.
//!
//! - `deposit`: the inbox (the operator, who created this contract) puts a report's fee in, naming the report, its
//!   project, the reporting agent and its owner. Only projects with a registered maintainer accept deposits. The
//!   contract itself asks Concordium's Agent Registry (CIS-8004) about the agent: it must exist, be Active, and be
//!   owned by the named owner. So the operator can only name a refund account that owns a live registered agent.
//! - `decide`: only that project's maintainer account. Valid or duplicate → the fee goes back to the owner; junk → to
//!   the public-good fund fixed when the contract was created. Nobody can name any other destination.
//! - `refund_expired`: anyone, once `refund_after` has passed without a decision → the fee goes back to the owner.
//! - `set_maintainer`: the operator registers a project's maintainer once; after that only the current maintainer can
//!   hand the project to another account.
//!
//! There is no withdraw: the operator can put fees in but can never take them out or redirect them.
#![no_std]
use concordium_std::*;

pub type ReportId = u64;
const MAX_PROJECT_LEN: usize = 64;

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Decision {
    Valid,
    Junk,
    Duplicate,
    Expired,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct Deposit {
    pub project: String,
    pub owner: AccountAddress,
    pub amount: Amount,
    pub at: Timestamp,
    pub settled: Option<Decision>,
    /// The CIS-8004 agent (token id) the registry confirmed `owner` owns. Last, so v1 readers of the fields above still work.
    pub agent: u64,
}

/// CIS-8004's `agentOf` answer, in the registry's own field order, read up to `status`; the fields after it are not
/// needed and are left unread.
#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct RegistryAgent {
    #[concordium(size_length = 1)]
    pub token_id: Vec<u8>,
    pub owner_account: AccountAddress,
    pub agent_uri: Option<String>,
    pub metadata_hash: Option<[u8; 32]>,
    pub external_reference: Option<ExternalReference>,
    pub agent_wallet: Option<AccountAddress>,
    pub status: AgentStatus,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct ExternalReference {
    pub contract_address: ContractAddress,
    pub kind: ExternalKind,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub enum ExternalKind {
    Cis8(Cis8Key),
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct Cis8Key {
    pub namespace: String,
    pub key_type: String,
    pub public_key: Vec<u8>,
}

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum AgentStatus {
    Active,
    Revoked,
}

/// A CIS-8004 token id: the agent number as u64 little-endian, sent with a one-byte length.
#[derive(Serialize, SchemaType)]
pub struct TokenId {
    #[concordium(size_length = 1)]
    pub id: Vec<u8>,
}

impl TokenId {
    pub fn of(agent: u64) -> TokenId { TokenId { id: agent.to_le_bytes().to_vec() } }
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S = StateApi> {
    operator: AccountAddress,
    fund: AccountAddress,
    refund_after: Duration,
    registry: ContractAddress,
    maintainers: StateMap<String, AccountAddress, S>,
    deposits: StateMap<ReportId, Deposit, S>,
}

#[derive(Serialize, SchemaType)]
pub struct InitParams {
    /// The public-good account junk fees go to. Fixed forever.
    pub fund: AccountAddress,
    /// How long a deposit waits for a decision before anyone may refund it to the owner.
    pub refund_after: Duration,
    /// Concordium's Agent Registry (CIS-8004) that deposits are checked against. Fixed forever.
    pub registry: ContractAddress,
}

#[derive(Serialize, SchemaType)]
pub struct DepositParams {
    pub report: ReportId,
    pub project: String,
    pub owner: AccountAddress,
    pub agent: u64,
}

#[derive(Serialize, SchemaType)]
pub struct DecideParams {
    pub report: ReportId,
    pub decision: Decision,
}

#[derive(Serialize, SchemaType)]
pub struct MaintainerParams {
    pub project: String,
    pub maintainer: AccountAddress,
}

#[derive(Serialize, SchemaType)]
pub struct ContractInfo {
    pub operator: AccountAddress,
    pub fund: AccountAddress,
    pub refund_after: Duration,
    pub registry: ContractAddress,
}

#[derive(Serial, SchemaType)]
#[concordium(repr(u8))]
pub enum Event {
    Deposited { report: ReportId, project: String, owner: AccountAddress, amount: Amount, agent: u64 },
    Settled { report: ReportId, decision: Decision, to: AccountAddress, amount: Amount },
    MaintainerSet { project: String, maintainer: AccountAddress },
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum Error {
    #[from(ParseError)]
    Parse,
    #[from(LogError)]
    Log,
    NotOperator,
    NotMaintainer,
    NoMaintainer,
    ProjectTooLong,
    ZeroAmount,
    ReportExists,
    UnknownReport,
    AlreadySettled,
    NotExpiredYet,
    BadDecision,
    TransferFailed,
    RegistryFailed,
    UnknownAgent,
    AgentRevoked,
    NotAgentOwner,
}

pub type ContractResult<T> = core::result::Result<T, Error>;

#[init(contract = "ari_escrow", parameter = "InitParams", event = "Event")]
fn init(ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<State> {
    let p: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        operator: ctx.init_origin(),
        fund: p.fund,
        refund_after: p.refund_after,
        registry: p.registry,
        maintainers: state_builder.new_map(),
        deposits: state_builder.new_map(),
    })
}

#[receive(contract = "ari_escrow", name = "set_maintainer", parameter = "MaintainerParams", error = "Error", mutable, enable_logger)]
fn set_maintainer(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: MaintainerParams = ctx.parameter_cursor().get()?;
    ensure!(p.project.len() <= MAX_PROJECT_LEN, Error::ProjectTooLong);
    let current = host.state().maintainers.get(&p.project).map(|m| *m);
    let allowed = match current {
        None => ctx.sender().matches_account(&host.state().operator),
        Some(m) => ctx.sender().matches_account(&m), // after the first registration, only the maintainer hands it on
    };
    ensure!(allowed, if current.is_none() { Error::NotOperator } else { Error::NotMaintainer });
    let _ = host.state_mut().maintainers.insert(p.project.clone(), p.maintainer);
    logger.log(&Event::MaintainerSet { project: p.project, maintainer: p.maintainer })?;
    Ok(())
}

#[receive(contract = "ari_escrow", name = "deposit", parameter = "DepositParams", error = "Error", mutable, payable, enable_logger)]
fn deposit(ctx: &ReceiveContext, host: &mut Host<State>, amount: Amount, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: DepositParams = ctx.parameter_cursor().get()?;
    ensure!(ctx.sender().matches_account(&host.state().operator), Error::NotOperator);
    ensure!(amount.micro_ccd > 0, Error::ZeroAmount);
    ensure!(host.state().maintainers.get(&p.project).is_some(), Error::NoMaintainer);
    ensure!(host.state().deposits.get(&p.report).is_none(), Error::ReportExists);
    let agent = registry_agent(host, p.agent)?.ok_or(Error::UnknownAgent)?;
    ensure!(agent.status == AgentStatus::Active, Error::AgentRevoked);
    ensure!(agent.owner_account == p.owner, Error::NotAgentOwner);
    let at = ctx.metadata().slot_time();
    let _ = host.state_mut().deposits.insert(p.report, Deposit { project: p.project.clone(), owner: p.owner, amount, at, settled: None, agent: p.agent });
    logger.log(&Event::Deposited { report: p.report, project: p.project, owner: p.owner, amount, agent: p.agent })?;
    Ok(())
}

// Asks the Agent Registry contract about an agent (read-only call: nothing in the registry changes).
fn registry_agent(host: &Host<State>, agent: u64) -> ContractResult<Option<RegistryAgent>> {
    let registry = host.state().registry;
    let answer = host
        .invoke_contract_read_only(&registry, &TokenId::of(agent), EntrypointName::new_unchecked("agentOf"), Amount::zero())
        .map_err(|_| Error::RegistryFailed)?;
    let mut answer = answer.ok_or(Error::RegistryFailed)?;
    answer.get().map_err(|_| Error::RegistryFailed)
}

// Marks the deposit settled first, then pays: the state change is what stops a second payout.
fn settle(host: &mut Host<State>, logger: &mut impl HasLogger, report: ReportId, decision: Decision) -> ContractResult<()> {
    let (to, amount) = {
        let mut d = host.state_mut().deposits.get_mut(&report).ok_or(Error::UnknownReport)?;
        ensure!(d.settled.is_none(), Error::AlreadySettled);
        d.settled = Some(decision);
        (d.owner, d.amount)
    };
    let to = if decision == Decision::Junk { host.state().fund } else { to };
    host.invoke_transfer(&to, amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Settled { report, decision, to, amount })?;
    Ok(())
}

#[receive(contract = "ari_escrow", name = "decide", parameter = "DecideParams", error = "Error", mutable, enable_logger)]
fn decide(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: DecideParams = ctx.parameter_cursor().get()?;
    ensure!(p.decision != Decision::Expired, Error::BadDecision);
    let project = host.state().deposits.get(&p.report).ok_or(Error::UnknownReport)?.project.clone();
    let maintainer = host.state().maintainers.get(&project).map(|m| *m).ok_or(Error::NoMaintainer)?;
    ensure!(ctx.sender().matches_account(&maintainer), Error::NotMaintainer);
    settle(host, logger, p.report, p.decision)
}

#[receive(contract = "ari_escrow", name = "refund_expired", parameter = "ReportId", error = "Error", mutable, enable_logger)]
fn refund_expired(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let report: ReportId = ctx.parameter_cursor().get()?;
    let at = host.state().deposits.get(&report).ok_or(Error::UnknownReport)?.at;
    let due = at.checked_add(host.state().refund_after).ok_or(Error::NotExpiredYet)?;
    ensure!(ctx.metadata().slot_time() >= due, Error::NotExpiredYet);
    settle(host, logger, report, Decision::Expired)
}

#[receive(contract = "ari_escrow", name = "view_deposit", parameter = "ReportId", return_value = "Option<Deposit>", error = "Error")]
fn view_deposit(ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Option<Deposit>> {
    let report: ReportId = ctx.parameter_cursor().get()?;
    Ok(host.state().deposits.get(&report).map(|d| d.clone()))
}

#[receive(contract = "ari_escrow", name = "view_maintainer", parameter = "String", return_value = "Option<AccountAddress>", error = "Error")]
fn view_maintainer(ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Option<AccountAddress>> {
    let project: String = ctx.parameter_cursor().get()?;
    Ok(host.state().maintainers.get(&project).map(|m| *m))
}

#[receive(contract = "ari_escrow", name = "view", return_value = "ContractInfo", error = "Error")]
fn view(_ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<ContractInfo> {
    let s = host.state();
    Ok(ContractInfo { operator: s.operator, fund: s.fund, refund_after: s.refund_after, registry: s.registry })
}

/// Test-only stand-in for the Agent Registry, built with `--features mock-registry`. Never in the deployed module.
#[cfg(feature = "mock-registry")]
pub mod mock_registry {
    use super::*;

    #[init(contract = "mock_registry")]
    fn init(_ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<StateMap<Vec<u8>, RegistryAgent, StateApi>> {
        Ok(state_builder.new_map())
    }

    #[receive(contract = "mock_registry", name = "set", parameter = "RegistryAgent", mutable)]
    fn set(ctx: &ReceiveContext, host: &mut Host<StateMap<Vec<u8>, RegistryAgent, StateApi>>) -> ReceiveResult<()> {
        let a: RegistryAgent = ctx.parameter_cursor().get()?;
        let _ = host.state_mut().insert(a.token_id.clone(), a);
        Ok(())
    }

    #[receive(contract = "mock_registry", name = "agentOf", parameter = "TokenId")]
    fn agent_of(ctx: &ReceiveContext, host: &Host<StateMap<Vec<u8>, RegistryAgent, StateApi>>) -> ReceiveResult<Option<RegistryAgent>> {
        let t: TokenId = ctx.parameter_cursor().get()?;
        Ok(host.state().get(&t.id).map(|a| a.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // CIS-8004 agentOf for agent #1565 on testnet, read Dec 8 2026: owner 4euPK8…, agent card URL, metadata hash,
    // a CIS-8 Solana key, agent wallet, Active, then fields this contract doesn't read.
    const REAL: &str = "01081d06000000000000e126f03a52419ad5e3611d40dcfd724efa65a3e30a4de5f704e6c97015733f6f016000000068747470733a2f2f6167656e7463617264732e736974652f346575504b384e5a474b4e574a726e35586b71775438575061744236485a347933694c4e50734e4b3974475372316b59746b2f623861366562363436313631346538372e6a736f6e01b8a6eb6461614e879938667f59385275e3342736b61d2356bc72a76ac019729d01013200000000000000000000000000000027000000736f6c616e613a457457545241425a61597136694d6665594b6f755275313636565532787161310700000065643235353139200000001909346d6de87cc976726e108dd6346c0d428a15ec8266b1dd9d6d66f9336da401e126f03a52419ad5e3611d40dcfd724efa65a3e30a4de5f704e6c97015733f6f0076cae026a2010000000000000000";

    fn hex(s: &str) -> Vec<u8> { (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect() }

    #[test]
    fn reads_the_real_registry_answer() {
        let a: Option<RegistryAgent> = Cursor::new(hex(REAL)).get().unwrap(); // trailing fields left unread, as on chain
        let a = a.expect("Some");
        assert_eq!(a.token_id, 1565u64.to_le_bytes().to_vec());
        assert_eq!(a.owner_account, AccountAddress(hex("e126f03a52419ad5e3611d40dcfd724efa65a3e30a4de5f704e6c97015733f6f").try_into().unwrap()));
        assert_eq!(a.status, AgentStatus::Active);
        assert_eq!(a.external_reference.unwrap().contract_address, ContractAddress::new(12801, 0));
        assert_eq!(to_bytes(&TokenId::of(1565)), hex("081d06000000000000"));
    }
}
