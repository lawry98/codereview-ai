package com.example.inventory;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Objects;
import java.util.Optional;
import javax.sql.DataSource;

public class StockDao {

    private static final String FIND_SQL =
            "SELECT sku, warehouse, on_hand, reorder_point FROM stock_levels WHERE sku = ? AND warehouse = ?";
    private static final String ADJUST_SQL =
            "UPDATE stock_levels SET on_hand = on_hand + ? WHERE sku = ? AND warehouse = ?";

    private final DataSource dataSource;

    /** @param dataSource the service's shared connection pool */
    public StockDao(DataSource dataSource) {
        this.dataSource = Objects.requireNonNull(dataSource, "dataSource");
    }

    public Optional<StockLevel> find(String sku, String warehouse) throws SQLException {
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(FIND_SQL)) {
            statement.setString(1, sku);
            statement.setString(2, warehouse);
            try (ResultSet rows = statement.executeQuery()) {
                return rows.next() ? Optional.of(map(rows)) : Optional.empty();
            }
        }
    }

    /** Adds {@code delta} (negative for picks) to the stock on hand; {@code false} if the warehouse has no such SKU. */
    public boolean adjust(String sku, String warehouse, int delta) throws SQLException {
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(ADJUST_SQL)) {
            statement.setInt(1, delta);
            statement.setString(2, sku);
            statement.setString(3, warehouse);
            return statement.executeUpdate() == 1;
        }
    }

    private static StockLevel map(ResultSet row) throws SQLException {
        return new StockLevel(
                row.getString("sku"), row.getString("warehouse"), row.getInt("on_hand"), row.getInt("reorder_point"));
    }
}
