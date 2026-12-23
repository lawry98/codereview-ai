module Admin
  class OrdersController < BaseController
    def index
      @orders = Order.placed_between(period).order(placed_at: :desc).limit(200)
    end

    def export
      range = period
      orders = Order.with_details.placed_between(range)
      send_data OrderCsvExport.new(orders).to_csv,
                type: "text/csv",
                filename: "orders-#{range.begin.to_date.iso8601}-to-#{range.end.to_date.iso8601}.csv"
    end

    private

    def period
      from = parse_date(params[:from]) || 30.days.ago.to_date
      to = parse_date(params[:to]) || Date.current
      from.beginning_of_day..to.end_of_day
    end

    def parse_date(value)
      Date.iso8601(value) if value.present?
    rescue Date::Error
      nil
    end
  end
end
