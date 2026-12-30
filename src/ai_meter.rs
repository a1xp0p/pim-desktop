//! Тарифы вводит пользователь в одной валюте за миллион токенов. Не смешиваем оценку и показания API.
use super::*;
#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Options {
    pub mode: String,
    pub input: f64,
    pub output: f64,
    pub cached: Option<f64>,
    pub tokens: u64,
    pub money: f64,
}
impl Options {
    pub fn settings(&self) -> Result<(usize, usize)> {
        if [
            self.input,
            self.output,
            self.cached.unwrap_or(0.),
            self.money,
        ]
        .iter()
        .any(|x| !x.is_finite() || *x < 0. || *x > 1e9)
        {
            return Err("Проверьте тарифы и бюджет".into());
        }
        if self.money > 0. && (self.input <= 0. || self.output <= 0.) {
            return Err("Для денежного бюджета укажите тарифы входа и выхода".into());
        }
        match self.mode.as_str() {
            "classic" => Ok((24, 0)),
            "eco" => Ok((6, 2)),
            "balanced" | "" => Ok((10, 4)),
            "deep" => Ok((16, 8)),
            _ => Err("Неизвестный режим анализа".into()),
        }
    }
    fn price(&self, input: u64, output: u64, cached: u64) -> f64 {
        let hit = input.min(cached);
        ((input - hit) as f64 * self.input
            + hit as f64 * self.cached.unwrap_or(self.input)
            + output as f64 * self.output)
            / 1e6
    }
}
#[derive(Default, Serialize)]
pub(super) struct Meter {
    pub steps: Vec<Value>,
    pub spend: f64,
    pub priced: bool,
    pub tokens: u64,
    pub cached: u64,
    pub reasoning: u64,
    pub estimated: usize,
    pub warning: bool,
    pub hits: usize,
    pub snapshots: usize,
    pub verified: usize,
    pub mode: String,
}
impl Meter {
    // Провайдер может считать иначе. Проверяем бюджет перед каждым обращением и ограничиваем длину генерации.
    pub fn allow(
        &mut self,
        options: &Options,
        used: usize,
        body: &mut Value,
        responses: bool,
    ) -> bool {
        self.priced = options.input > 0. && options.output > 0.;
        let mut available = u64::MAX;
        if options.tokens > 0 {
            let projected = self.tokens.saturating_add(used as u64);
            self.warning |= projected as f64 >= options.tokens as f64 * 0.8;
            available = options.tokens.saturating_sub(projected)
        }
        if options.money > 0. {
            let projected = self.spend + options.price(used as u64, 0, 0);
            self.warning |= projected >= options.money * 0.8;
            available =
                available.min(((options.money - projected) * 1e6 / options.output).floor() as u64);
        }
        if available < 128 {
            return false;
        }
        if available != u64::MAX {
            body[if responses {
                "max_output_tokens"
            } else {
                "max_tokens"
            }] = json!(available.min(8192));
        }
        true
    }
    pub fn record(
        &mut self,
        options: &Options,
        result: &Value,
        used: usize,
        parts: Value,
        elapsed: u128,
    ) {
        let u = &result["usage"];
        let input = u["input_tokens"]
            .as_u64()
            .or_else(|| u["prompt_tokens"].as_u64());
        let output = u["output_tokens"]
            .as_u64()
            .or_else(|| u["completion_tokens"].as_u64());
        let cached = u["input_tokens_details"]["cached_tokens"]
            .as_u64()
            .or_else(|| u["prompt_tokens_details"]["cached_tokens"].as_u64())
            .or_else(|| u["prompt_cache_hit_tokens"].as_u64())
            .unwrap_or(0);
        let reasoning = u["output_tokens_details"]["reasoning_tokens"]
            .as_u64()
            .or_else(|| u["completion_tokens_details"]["reasoning_tokens"].as_u64())
            .unwrap_or(0);
        let i = input.unwrap_or(used as u64);
        let o = output.unwrap_or_else(|| {
            u["total_tokens"]
                .as_u64()
                .map(|n| n.saturating_sub(i))
                .unwrap_or_else(|| window::estimate(result) as u64)
        });
        let approx = input.is_none() || output.is_none();
        self.estimated += usize::from(approx);
        let price = options.price(i, o, cached);
        self.tokens = self
            .tokens
            .saturating_add(u["total_tokens"].as_u64().unwrap_or(i.saturating_add(o)));
        self.spend += price;
        self.cached += cached;
        self.reasoning += reasoning;
        self.steps.push(json!({"input":i,"output":o,"estimate":used,"approx":approx,"cached":cached,"reasoning":reasoning,"cost":price,"ms":elapsed,"parts":parts}));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn budget_and_rates() {
        let o = Options {
            input: 2.,
            output: 8.,
            cached: Some(1.),
            tokens: 1500,
            ..Default::default()
        };
        let mut m = Meter::default();
        let mut b = json!({});
        assert!(m.allow(&o, 1200, &mut b, true));
        assert!(m.warning);
        assert_eq!(b["max_output_tokens"], 300);
        m.record(&o,&json!({"usage":{"input_tokens":1200,"output_tokens":150,"input_tokens_details":{"cached_tokens":200},"output_tokens_details":{"reasoning_tokens":11}}}),1200,json!({}),1);
        assert!((m.spend - 0.0034).abs() < 0.0000001);
        assert_eq!(m.reasoning, 11);
        assert!(!m.allow(&o, 50, &mut b, false));
        assert!(!m.allow(
            &Options {
                money: 0.004,
                input: 2.,
                output: 8.,
                ..Default::default()
            },
            400,
            &mut b,
            false
        ));
    }
}
