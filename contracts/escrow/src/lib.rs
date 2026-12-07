//! Escrow for the Accountable Report Inbox: holds each report's CCD review fee until the project's maintainer decides.
//!
//! - `deposit`: the inbox (the operator, who created this contract) puts a report's fee in, naming the report, its
//!   project and the agent owner who paid. Only projects with a registered maintainer accept deposits.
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
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S = StateApi> {
    operator: AccountAddress,
    fund: AccountAddress,
    refund_after: Duration,
    maintainers: StateMap<String, AccountAddress, S>,
    deposits: StateMap<ReportId, Deposit, S>,
}

#[derive(Serialize, SchemaType)]
pub struct InitParams {
    /// The public-good account junk fees go to. Fixed forever.
    pub fund: AccountAddress,
    /// How long a deposit waits for a decision before anyone may refund it to the owner.
    pub refund_after: Duration,
}

#[derive(Serialize, SchemaType)]
pub struct DepositParams {
    pub report: ReportId,
    pub project: String,
    pub owner: AccountAddress,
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
}

#[derive(Serial, SchemaType)]
#[concordium(repr(u8))]
pub enum Event {
    Deposited { report: ReportId, project: String, owner: AccountAddress, amount: Amount },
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
}

pub type ContractResult<T> = core::result::Result<T, Error>;

#[init(contract = "ari_escrow", parameter = "InitParams", event = "Event")]
fn init(ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<State> {
    let p: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        operator: ctx.init_origin(),
        fund: p.fund,
        refund_after: p.refund_after,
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
    let at = ctx.metadata().slot_time();
    let _ = host.state_mut().deposits.insert(p.report, Deposit { project: p.project.clone(), owner: p.owner, amount, at, settled: None });
    logger.log(&Event::Deposited { report: p.report, project: p.project, owner: p.owner, amount })?;
    Ok(())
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
    Ok(ContractInfo { operator: s.operator, fund: s.fund, refund_after: s.refund_after })
}
