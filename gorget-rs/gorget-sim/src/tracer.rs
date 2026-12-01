//! Our own call tracer (a revm Inspector): records every call / create / selfdestruct frame with
//! its type, from, to, transferred value and whether it reverted. Replaces `debug_traceTransaction`
//! with `callTracer`, which the public Base Sepolia RPC doesn't offer.

use alloy_primitives::{Address, U256};
use revm::interpreter::{CallInputs, CallOutcome, CallScheme, CreateInputs, CreateOutcome, CreateScheme};
use revm::Inspector;

#[derive(Debug, Clone)]
pub struct Frame {
    pub parent: Option<usize>,
    pub kind: &'static str,
    pub from: Address,
    pub to: Address,
    /// Value actually transferred (0 for DELEGATECALL / STATICCALL, whose value is only "apparent").
    pub value: U256,
    pub reverted: bool,
}

#[derive(Default, Debug)]
pub struct CallTracer {
    pub frames: Vec<Frame>,
    stack: Vec<usize>,
    /// Set if the frame bookkeeping ever goes out of balance (then the trace can't be trusted).
    pub broken: bool,
}

impl CallTracer {
    fn open(&mut self, f: Frame) {
        let i = self.frames.len();
        self.frames.push(f);
        self.stack.push(i);
    }
    fn close(&mut self, ok: bool) -> Option<usize> {
        match self.stack.pop() {
            Some(i) => {
                self.frames[i].reverted = !ok;
                Some(i)
            }
            None => {
                self.broken = true;
                None
            }
        }
    }
    /// A frame's effects survive only if neither it nor any ancestor reverted.
    pub fn effectively_reverted(&self, mut i: usize) -> bool {
        loop {
            let f = &self.frames[i];
            if f.reverted {
                return true;
            }
            match f.parent {
                Some(p) => i = p,
                None => return false,
            }
        }
    }
    pub fn balanced(&self) -> bool {
        !self.broken && self.stack.is_empty()
    }
}

impl<CTX> Inspector<CTX> for CallTracer {
    fn call(&mut self, _ctx: &mut CTX, inputs: &mut CallInputs) -> Option<CallOutcome> {
        let kind = match inputs.scheme {
            CallScheme::Call => "CALL",
            CallScheme::CallCode => "CALLCODE",
            CallScheme::DelegateCall => "DELEGATECALL",
            CallScheme::StaticCall => "STATICCALL",
        };
        let value = inputs.transfer_value().unwrap_or(U256::ZERO);
        let parent = self.stack.last().copied();
        self.open(Frame { parent, kind, from: inputs.caller, to: inputs.target_address, value, reverted: false });
        None
    }

    fn call_end(&mut self, _ctx: &mut CTX, _inputs: &CallInputs, outcome: &mut CallOutcome) {
        self.close(outcome.instruction_result().is_ok());
    }

    fn create(&mut self, _ctx: &mut CTX, inputs: &mut CreateInputs) -> Option<CreateOutcome> {
        let kind = match inputs.scheme() {
            CreateScheme::Create2 { .. } => "CREATE2",
            _ => "CREATE",
        };
        let parent = self.stack.last().copied();
        self.open(Frame { parent, kind, from: inputs.caller(), to: Address::ZERO, value: inputs.value(), reverted: false });
        None
    }

    fn create_end(&mut self, _ctx: &mut CTX, _inputs: &CreateInputs, outcome: &mut CreateOutcome) {
        if let Some(i) = self.close(outcome.instruction_result().is_ok()) {
            self.frames[i].to = outcome.address.unwrap_or(Address::ZERO);
        }
    }

    fn selfdestruct(&mut self, contract: Address, target: Address, value: U256) {
        let parent = self.stack.last().copied();
        self.frames.push(Frame { parent, kind: "SELFDESTRUCT", from: contract, to: target, value, reverted: false });
    }
}
